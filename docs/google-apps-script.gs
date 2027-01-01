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
    'Destination/ city',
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
  summary: [
    'Order Date',
    'Hospital / Client',
    'Person Name',
    'Mobile Number',
    'Product',
    'Total Lots',
    'Total Quantity',
    'Unit',
    'Cancelled Lots',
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

function ensureCapacity(sheet, neededRows, neededCols) {
  if (neededRows && sheet.getMaxRows() < neededRows) {
    sheet.insertRowsAfter(sheet.getMaxRows(), neededRows - sheet.getMaxRows());
  }
  if (neededCols && sheet.getMaxColumns() < neededCols) {
    sheet.insertColumnsAfter(sheet.getMaxColumns(), neededCols - sheet.getMaxColumns());
  }
}

function getHeaderIndexMap(sheet) {
  var lastCol = Math.max(1, sheet.getLastColumn());
  var rawHeaders = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  var map = {};
  for (var i = 0; i < rawHeaders.length; i++) {
    var key = String(rawHeaders[i] || '').trim().toLowerCase();
    if (key) map[key] = i;
  }
  return map;
}

function normalizeDateCell(cell, tz) {
  if (cell instanceof Date) {
    return Utilities.formatDate(cell, tz, 'yyyy-MM-dd');
  }
  var s = String(cell || '').trim();
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  var m = /^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/.exec(s);
  if (m) {
    return m[3] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[1]).slice(-2);
  }
  return s;
}

function normalizeClientKey(mobileVal, nameVal) {
  var digits = String(mobileVal || '').replace(/\D/g, '');
  if (digits.length >= 7) return digits.slice(-10);
  return String(nameVal || '').trim().toLowerCase();
}

function normalizeLookupKey(raw) {
  return String(raw || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function getHeaderMatchIndex(existingHeaders, aliases) {
  for (var ai = 0; ai < aliases.length; ai++) {
    var idx = existingHeaders.indexOf(aliases[ai]);
    if (idx !== -1) return idx;
  }
  return -1;
}

function ensureColumnBefore(sheet, targetAliases, newHeader, newHeaderAliases) {
  var lastCol = Math.max(1, sheet.getLastColumn());
  var existingHeaders = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) {
    return String(h || '').trim().toLowerCase();
  });
  if (getHeaderMatchIndex(existingHeaders, newHeaderAliases) !== -1) {
    return false;
  }
  var targetIdx = getHeaderMatchIndex(existingHeaders, targetAliases);
  if (targetIdx === -1) {
    return false;
  }
  // Insert immediately before the target column (1-indexed in Apps Script)
  sheet.insertColumnBefore(targetIdx + 1);
  sheet.getRange(1, targetIdx + 1, 1, 1)
    .setValue(newHeader)
    .setFontWeight('bold')
    .setBackground('#F3F4F6')
    .setFontColor('#202124');
  return true;
}

function buildHospitalCityMap(ss, hospitalsTab) {
  var map = {};
  var tab = String(hospitalsTab || 'HOSPITALS').trim();
  var rows = readSheetObjects(ss, tab);
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    var name = '';
    var city = '';
    var keys = Object.keys(r);
    for (var k = 0; k < keys.length; k++) {
      var origKey = keys[k];
      var lk = origKey.trim().toLowerCase();
      var val = String(r[origKey] || '').trim();
      if (!val) continue;
      if (!name && (lk === 'hospital name' || lk === 'hospital' || lk === 'name')) {
        name = val;
      } else if (
        !city &&
        (lk === 'city' ||
          lk === 'destination/ city' ||
          lk === 'destination / city' ||
          lk === 'destination/city' ||
          lk === 'destination')
      ) {
        city = val;
      }
    }
    if (name && city) {
      map[normalizeLookupKey(name)] = city;
    }
  }
  return map;
}

function ensureSheet(ss, tabName, headers) {
  var name = String(tabName || '').trim();
  if (!name) return null;
  var sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
  }
  if (sheet.getLastRow() === 0 && headers && headers.length > 0) {
    ensureCapacity(sheet, 1, headers.length);
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.getRange(1, 1, 1, headers.length)
      .setFontWeight('bold')
      .setBackground('#F3F4F6')
      .setFontColor('#202124');
    sheet.setFrozenRows(1);
  } else if (headers && headers.length > 0) {
    // Non-destructively insert "Destination/ city" directly before "Hospital Name" on existing ORDER LOTS sheets
    var headerAliases = {
      'destination/ city': ['destination/ city', 'destination / city', 'destination/city', 'destination', 'city'],
      'remarks': ['remarks', 'remark'],
      'lot number': ['lot number', 'lot no', 'lot no.', 'lot #', 'lot numbers', 'lot count'],
    };
    var hasDestSpec = headers.some(function (h) {
      return String(h).trim().toLowerCase() === 'destination/ city';
    });
    if (hasDestSpec) {
      ensureColumnBefore(
        sheet,
        ['hospital name', 'hospital'],
        'Destination/ city',
        headerAliases['destination/ city']
      );
    }

    // Re-read headers after any insertion so newly inserted columns are not appended again
    var lastCol = Math.max(1, sheet.getLastColumn());
    var existingHeaders = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) {
      return String(h || '').trim().toLowerCase();
    });
    var missing = headers.filter(function (h) {
      var key = String(h).trim().toLowerCase();
      var candidates = headerAliases[key] || [key];
      return getHeaderMatchIndex(existingHeaders, candidates) === -1;
    });
    if (missing.length > 0) {
      var startCol = sheet.getLastColumn() + 1;
      ensureCapacity(sheet, 1, startCol + missing.length - 1);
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

function replaceLotRowsForOrder(sheet, orderId, lotRows, orderUpdateStatus, hospitalCityMap) {
  var targetOrderId = String(orderId || '').trim();
  if (!targetOrderId) return;
  var cityLookup = hospitalCityMap || {};

  var prevUpdateStatusByLotId = {};
  var prevUpdateDateByLotId = {};
  var lastRow = sheet.getLastRow();
  var lastCol = Math.max(1, sheet.getLastColumn());
  if (lastRow >= 2) {
    var hMap = getHeaderIndexMap(sheet);
    var colLotId = hMap['lot id'] !== undefined ? hMap['lot id'] : 0;
    var colOrderId = hMap['order id'] !== undefined ? hMap['order id'] : 1;
    var colUpdateDate = hMap['update date'];
    var colUpdateStatus = hMap['update status'];

    var existingRows = sheet.getRange(2, 1, lastRow - 1, lastCol).getValues();
    // Read previous per-lot update status/date, then delete bottom-up so row indexes stay valid
    for (var i = existingRows.length - 1; i >= 0; i--) {
      var r = existingRows[i];
      if (String(r[colOrderId] || '').trim() === targetOrderId) {
        var existingLotId = String(r[colLotId] || '').trim();
        if (existingLotId) {
          if (colUpdateStatus !== undefined) {
            prevUpdateStatusByLotId[existingLotId] = String(r[colUpdateStatus] || '').trim();
          }
          if (colUpdateDate !== undefined && r[colUpdateDate]) {
            prevUpdateDateByLotId[existingLotId] = r[colUpdateDate];
          }
        }
        sheet.deleteRow(i + 2);
      }
    }
  }

  if (!lotRows || lotRows.length === 0) return;

  // Map incoming fields strictly by header name so Remarks/Remark, Update Status,
  // and Lot Number always land in the right column even if renamed or reordered.
  var headerLastCol = Math.max(DEFAULT_HEADERS.lots.length, sheet.getLastColumn());
  var activeHeaders = sheet.getRange(1, 1, 1, headerLastCol).getValues()[0].map(function (h) {
    return String(h || '').trim().toLowerCase();
  });

  var values = lotRows.map(function (l, idx) {
    var lotId = String(l.lot_id || '').trim();
    var lotNum = l.lot_number !== undefined && l.lot_number !== null && l.lot_number !== ''
      ? l.lot_number
      : (idx + 1);
    // Respect explicit per-lot update_status (including '' for untouched lots).
    // Preserve prior 'Updated' status on untouched lots from earlier edits.
    var hasExplicitStatus = l.update_status !== undefined && l.update_status !== null;
    var updStatus = '';
    if (hasExplicitStatus) {
      var incomingStatus = String(l.update_status).trim();
      updStatus = incomingStatus || (lotId ? (prevUpdateStatusByLotId[lotId] || '') : '');
    } else {
      updStatus = orderUpdateStatus || (lotId ? (prevUpdateStatusByLotId[lotId] || '') : '');
    }
    var updDate = (hasExplicitStatus && !String(l.update_status).trim() && lotId && prevUpdateDateByLotId[lotId])
      ? prevUpdateDateByLotId[lotId]
      : (l.update_date || '');
    var remarkText = l.remarks !== undefined && l.remarks !== null
      ? String(l.remarks)
      : (l.remark !== undefined && l.remark !== null ? String(l.remark) : '');

    var rawHospitalName = String(l.hospital_name || '').trim();
    var destCity = String(l.destination_city || l.destination || '').trim();
    if (!destCity && rawHospitalName) {
      destCity = cityLookup[normalizeLookupKey(rawHospitalName)] || '';
    }

    var fieldByHeader = {
      'lot id': l.lot_id || '',
      'order id': l.order_id || targetOrderId,
      'order date': l.order_date || '',
      'submission date': l.submission_date || '',
      'submission time': l.submission_time || '',
      'person name': l.person_name || '',
      'client name': l.person_name || '',
      'mobile number': l.mobile_number || '',
      'mobile': l.mobile_number || '',
      'destination/ city': destCity,
      'destination / city': destCity,
      'destination/city': destCity,
      'destination': destCity,
      'city': destCity,
      'hospital name': l.hospital_name || '',
      'product': l.product || '',
      'order quantity': l.order_quantity != null ? l.order_quantity : '',
      'quantity': l.order_quantity != null ? l.order_quantity : '',
      'unit': l.unit || '',
      'calibration time': l.calibration_time || '',
      'lot status': l.lot_status || '',
      'status': l.lot_status || '',
      'update date': updDate,
      'cancellation status': l.cancellation_status || '',
      'remarks': remarkText,
      'remark': remarkText,
      'update status': updStatus,
      'lot number': lotNum,
      'lot no': lotNum,
      'lot no.': lotNum,
      'lot #': lotNum,
      'lot numbers': lotNum,
      'lot count': lotNum,
    };

    var rowOut = [];
    for (var c = 0; c < activeHeaders.length; c++) {
      var h = activeHeaders[c];
      if (Object.prototype.hasOwnProperty.call(fieldByHeader, h)) {
        rowOut.push(fieldByHeader[h]);
      } else {
        rowOut.push('');
      }
    }
    return rowOut;
  });

  var startRow = sheet.getLastRow() + 1;
  ensureCapacity(sheet, startRow + values.length - 1, values[0].length);
  sheet.getRange(startRow, 1, values.length, values[0].length).setValues(values);
}

/**
 * Counts Lot Number sequentially (1, 2, 3...) by (Order Date + Product + Hospital/Client)
 * across all active (non-Cancelled) rows in ORDER LOTS, and refreshes LOT SUMMARY tab.
 * When one representative submits multi-lot orders across multiple hospitals, each hospital
 * gets its own independent count (1, 2, 3...). Falls back to representative mobile/name
 * when Hospital Name is blank or "Not specified".
 */
function normalizeHospitalKey(raw) {
  var s = String(raw || '').trim();
  if (!s) return '';
  var lower = s.toLowerCase();
  if (lower === 'not specified' || lower === 'n/a' || lower === 'na' || lower === '-' || lower === 'none') {
    return '';
  }
  return s;
}

function recalculateLotNumbersAndSummary(ss, lotsTab, summaryTab, hospitalsTab) {
  var lotsSheet = ensureSheet(ss, lotsTab, DEFAULT_HEADERS.lots);
  var summarySheet = ensureSheet(ss, summaryTab, DEFAULT_HEADERS.summary);
  var hospitalCityMap = buildHospitalCityMap(ss, hospitalsTab || 'HOSPITALS');
  var tz = ss.getSpreadsheetTimeZone() || 'Asia/Kolkata';

  var lastRow = lotsSheet.getLastRow();
  var lastCol = Math.max(1, lotsSheet.getLastColumn());
  var summaryMap = {};
  var activeRowsCounted = 0;
  var destinationsFilled = 0;

  if (lastRow >= 2) {
    var hMap = getHeaderIndexMap(lotsSheet);
    var colDate = hMap['order date'];
    var colName = hMap['person name'] !== undefined ? hMap['person name'] : hMap['client name'];
    var colMobile = hMap['mobile number'] !== undefined ? hMap['mobile number'] : hMap['mobile'];
    var colDest =
      hMap['destination/ city'] !== undefined ? hMap['destination/ city'] :
      hMap['destination / city'] !== undefined ? hMap['destination / city'] :
      hMap['destination/city'] !== undefined ? hMap['destination/city'] :
      hMap['destination'] !== undefined ? hMap['destination'] :
      hMap['city'];
    var colHospital = hMap['hospital name'] !== undefined ? hMap['hospital name'] : hMap['hospital'];
    var colProduct = hMap['product'];
    var colQty = hMap['order quantity'] !== undefined ? hMap['order quantity'] : hMap['quantity'];
    var colUnit = hMap['unit'];
    var colStatus = hMap['lot status'] !== undefined ? hMap['lot status'] : hMap['status'];
    var colLotNum =
      hMap['lot number'] !== undefined ? hMap['lot number'] :
      hMap['lot no'] !== undefined ? hMap['lot no'] :
      hMap['lot no.'] !== undefined ? hMap['lot no.'] :
      hMap['lot #'] !== undefined ? hMap['lot #'] :
      hMap['lot numbers'] !== undefined ? hMap['lot numbers'] :
      hMap['lot count'];

    var data = lotsSheet.getRange(2, 1, lastRow - 1, lastCol).getValues();
    var lotNumOut = [];
    var destOut = [];
    var destChanged = false;

    for (var i = 0; i < data.length; i++) {
      var row = data[i];
      var orderDate = colDate !== undefined ? normalizeDateCell(row[colDate], tz) : '';
      var personName = colName !== undefined ? String(row[colName] || '').trim() : '';
      var mobile = colMobile !== undefined ? String(row[colMobile] || '').trim() : '';
      var hospitalRaw = colHospital !== undefined ? normalizeHospitalKey(row[colHospital]) : '';
      var currentDest = colDest !== undefined ? String(row[colDest] || '').trim() : '';
      if (colDest !== undefined) {
        if (!currentDest && hospitalRaw) {
          var matchedCity = hospitalCityMap[normalizeLookupKey(hospitalRaw)] || '';
          if (matchedCity) {
            currentDest = matchedCity;
            destChanged = true;
            destinationsFilled += 1;
          }
        }
        destOut.push([currentDest]);
      }
      var product = colProduct !== undefined ? String(row[colProduct] || '').trim() : '';
      var qtyNum = colQty !== undefined ? (parseFloat(row[colQty]) || 0) : 0;
      var unit = colUnit !== undefined ? String(row[colUnit] || '').trim() : '';
      var status = colStatus !== undefined ? String(row[colStatus] || '').trim().toLowerCase() : '';

      var hasKey = Boolean(orderDate || product || hospitalRaw || mobile || personName);
      if (!hasKey) {
        lotNumOut.push(['']);
        continue;
      }

      // Group each hospital client independently (even if placed by the same representative).
      // Fall back to representative mobile/name when no hospital is specified on the lot.
      var clientKey = hospitalRaw
        ? ('hosp:' + hospitalRaw.replace(/\s+/g, ' ').toLowerCase())
        : ('rep:' + normalizeClientKey(mobile, personName));
      var groupKey = orderDate + '||' + product.toLowerCase() + '||' + clientKey;

      if (!summaryMap[groupKey]) {
        summaryMap[groupKey] = {
          orderDate: orderDate,
          hospitalClient: hospitalRaw || personName || mobile || 'Unknown',
          personName: personName || '',
          mobile: mobile,
          product: product || 'Unspecified',
          totalLots: 0,
          totalQty: 0,
          unit: unit,
          cancelledLots: 0,
        };
      } else {
        if (personName && !summaryMap[groupKey].personName) {
          summaryMap[groupKey].personName = personName;
        }
        if (unit && !summaryMap[groupKey].unit) {
          summaryMap[groupKey].unit = unit;
        }
      }

      if (status === 'cancelled') {
        summaryMap[groupKey].cancelledLots += 1;
        lotNumOut.push(['']);
      } else {
        summaryMap[groupKey].totalLots += 1;
        summaryMap[groupKey].totalQty += qtyNum;
        activeRowsCounted += 1;
        lotNumOut.push([summaryMap[groupKey].totalLots]);
      }
    }

    if (colDest !== undefined && destChanged && destOut.length > 0) {
      lotsSheet.getRange(2, colDest + 1, destOut.length, 1).setValues(destOut);
    }

    if (colLotNum !== undefined && lotNumOut.length > 0) {
      var lotRange = lotsSheet.getRange(2, colLotNum + 1, lotNumOut.length, 1);
      lotRange.setValues(lotNumOut);
      if (lotRange.setNumberFormat) {
        lotRange.setNumberFormat('0');
      }
    }
  }

  // Rewrite LOT SUMMARY tab header + rows cleanly (auto-generated summary tab)
  var clearCols = Math.max(DEFAULT_HEADERS.summary.length, summarySheet.getLastColumn());
  var existingSummaryRows = summarySheet.getLastRow();
  if (existingSummaryRows >= 1) {
    summarySheet.getRange(1, 1, existingSummaryRows, clearCols).clearContent();
  }
  ensureCapacity(summarySheet, 1, DEFAULT_HEADERS.summary.length);
  summarySheet.getRange(1, 1, 1, DEFAULT_HEADERS.summary.length)
    .setValues([DEFAULT_HEADERS.summary])
    .setFontWeight('bold')
    .setBackground('#F3F4F6')
    .setFontColor('#202124');
  summarySheet.setFrozenRows(1);

  var keys = Object.keys(summaryMap).sort();
  if (keys.length > 0) {
    var summaryRows = keys.map(function (k) {
      var s = summaryMap[k];
      return [
        s.orderDate,
        s.hospitalClient,
        s.personName,
        s.mobile,
        s.product,
        s.totalLots,
        Math.round(s.totalQty * 1000) / 1000,
        s.unit,
        s.cancelledLots,
      ];
    });
    ensureCapacity(summarySheet, summaryRows.length + 1, DEFAULT_HEADERS.summary.length);
    summarySheet.getRange(2, 1, summaryRows.length, DEFAULT_HEADERS.summary.length).setValues(summaryRows);
  }

  if (typeof SpreadsheetApp !== 'undefined' && SpreadsheetApp.flush) {
    SpreadsheetApp.flush();
  }

  return {
    groups: keys.length,
    activeLotsCounted: activeRowsCounted,
    destinationsFilled: destinationsFilled,
  };
}

function onOpen() {
  try {
    SpreadsheetApp.getUi()
      .createMenu('SHREEJI')
      .addItem('Recount Lot Numbers & Fill Destinations', 'recountLotNumbersFromMenu')
      .addToUi();
  } catch (ignore) {}
}

function recountLotNumbersFromMenu() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) return;
  var stats = recalculateLotNumbersAndSummary(ss, 'ORDER LOTS', 'LOT SUMMARY', 'HOSPITALS');
  try {
    var extra = stats.destinationsFilled > 0
      ? '\nFilled ' + stats.destinationsFilled + ' blank Destination/ city cell(s) from HOSPITALS.'
      : '';
    SpreadsheetApp.getUi().alert(
      'SHREEJI Lot Count Complete',
      'Counted ' + stats.activeLotsCounted + ' active lot(s) by Date + Product + Client across ' + stats.groups + ' group(s).' + extra + '\nUpdated "ORDER LOTS" and "LOT SUMMARY".',
      SpreadsheetApp.getUi().ButtonSet.OK
    );
  } catch (ignore) {}
}

function doGet(e) {
  return jsonResponse({
    ok: true,
    service: 'SHREEJI Google Sheets Sync Bridge',
    version: '1.7',
    columns_added: ['Destination/ city', 'Remarks', 'Update Status', 'Lot Number'],
    features: ['destination_city_before_hospital', 'lot_number_by_date_product_hospital_client', 'lot_summary_tab', 'per_lot_update_status', 'remarks_column_mapping', 'sheet_menu_recount'],
    message: 'Web app v1.7 is live. Adds Destination/ city right before Hospital Name (populated from registered hospital city) and counts Lot Numbers sequentially by Date + Product + Hospital/Client.',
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
    var summaryTab = sheetsCfg.summary_tab || payload.summary_tab || 'LOT SUMMARY';

    var ss = getTargetSpreadsheet(payload.spreadsheet_id);

    if (event === 'sheets.test') {
      ensureSheet(ss, ordersTab, DEFAULT_HEADERS.orders);
      ensureSheet(ss, lotsTab, DEFAULT_HEADERS.lots);
      ensureSheet(ss, clientsTab, DEFAULT_HEADERS.clients);
      ensureSheet(ss, hospitalsTab, DEFAULT_HEADERS.hospitals);
      var testRecount = recalculateLotNumbersAndSummary(ss, lotsTab, summaryTab, hospitalsTab);
      var destNote = testRecount.destinationsFilled > 0
        ? ' Filled ' + testRecount.destinationsFilled + ' Destination/ city cell(s) from ' + hospitalsTab + '.'
        : '';
      return jsonResponse({
        ok: true,
        version: '1.7',
        event: 'sheets.test',
        spreadsheet: ss.getName(),
        tabs: [ordersTab, lotsTab, clientsTab, hospitalsTab, summaryTab],
        lots_headers: DEFAULT_HEADERS.lots,
        summary_groups: testRecount.groups,
        active_lots_counted: testRecount.activeLotsCounted,
        destinations_filled: testRecount.destinationsFilled,
        message: 'Connected (Script v1.7)! All 5 tabs ready, Destination/ city column ensured before Hospital Name,' + destNote + ' ' + testRecount.activeLotsCounted + ' lot(s) counted across ' + testRecount.groups + ' group(s).',
      });
    }

    if (event === 'sheets.recount_lots') {
      var recountStats = recalculateLotNumbersAndSummary(ss, lotsTab, summaryTab, hospitalsTab);
      var recountDestNote = recountStats.destinationsFilled > 0
        ? ' Filled ' + recountStats.destinationsFilled + ' Destination/ city cell(s) from ' + hospitalsTab + '.'
        : '';
      return jsonResponse({
        ok: true,
        version: '1.7',
        event: 'sheets.recount_lots',
        summary_groups: recountStats.groups,
        active_lots_counted: recountStats.activeLotsCounted,
        destinations_filled: recountStats.destinationsFilled,
        message: 'Recounted ' + recountStats.activeLotsCounted + ' active lot(s) by Date + Product + Hospital/Client across ' + recountStats.groups + ' group(s).' + recountDestNote + ' Updated "' + summaryTab + '" tab.',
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
      var hospitalCityMap = buildHospitalCityMap(ss, hospitalsTab);
      if (payload.order_row) {
        upsertOrderRow(orderSheet, payload.order_row);
        replaceLotRowsForOrder(
          lotsSheet,
          payload.order_row.order_id,
          Array.isArray(payload.lot_rows) ? payload.lot_rows : [],
          payload.order_row.update_status || '',
          hospitalCityMap
        );
      }
      var syncStats = recalculateLotNumbersAndSummary(ss, lotsTab, summaryTab, hospitalsTab);
      return jsonResponse({
        ok: true,
        version: '1.7',
        event: 'sheets.sync',
        order_id: payload.order_row ? payload.order_row.order_id : null,
        lots_written: Array.isArray(payload.lot_rows) ? payload.lot_rows.length : 0,
        summary_groups: syncStats.groups,
        active_lots_counted: syncStats.activeLotsCounted,
        destinations_filled: syncStats.destinationsFilled,
        message: 'Order synced with Destination/ city and ' + syncStats.activeLotsCounted + ' lot(s) counted by Date + Product + Hospital/Client.',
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
