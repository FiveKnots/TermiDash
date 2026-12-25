// ============================================================
// API & DATA FETCHING MODULE
// ============================================================

// JSONBin.io Credentials for Knowledge Repository
const BIN_ID = '6a58741cf5f4af5e299602e3';
const MASTER_KEY = '$2a$10$mpEqQgMdc.1wQV.yIvNaaufcuHdBY1eCZJueBmT6x3gjGuzJ3DBBW';
const JSONBIN_URL = `https://api.jsonbin.io/v3/b/${BIN_ID}`;

const yieldFrame = () => new Promise(resolve => setTimeout(resolve, 0));

/**
 * Non-blocking RFC-4180 CSV parser that yields to the browser event loop
 * every chunk so loading animations stay smooth even on 70k+ row datasets.
 * Preserves leading zeros and returns row objects with defval: "".
 */
export const parseCsvAsync = async (text, onProgress) => {
  if (!text) return [];
  const src = text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;
  const len = src.length;
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  let headers = null;
  let i = 0;
  let parsedRows = 0;

  const commitRow = () => {
    row.push(field);
    field = '';
    if (!headers) {
      if (row.some(c => c !== '')) headers = row;
    } else if (row.some(c => c !== '')) {
      const obj = {};
      for (let c = 0; c < headers.length; c++) {
        obj[headers[c]] = c < row.length ? row[c] : '';
      }
      rows.push(obj);
      parsedRows++;
    }
    row = [];
  };

  while (i < len) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < len && src[i + 1] === '"') {
          field += '"';
          i += 2;
        } else {
          inQuotes = false;
          i++;
        }
      } else {
        field += ch;
        i++;
      }
    } else if (ch === '"') {
      inQuotes = true;
      i++;
    } else if (ch === ',') {
      row.push(field);
      field = '';
      i++;
    } else if (ch === '\r') {
      commitRow();
      i += (i + 1 < len && src[i + 1] === '\n') ? 2 : 1;
      if (parsedRows > 0 && parsedRows % 8000 === 0) {
        onProgress?.({ stage: 'parsing', rows: parsedRows });
        await yieldFrame();
      }
    } else if (ch === '\n') {
      commitRow();
      i++;
      if (parsedRows > 0 && parsedRows % 8000 === 0) {
        onProgress?.({ stage: 'parsing', rows: parsedRows });
        await yieldFrame();
      }
    } else {
      field += ch;
      i++;
    }
  }
  if (field.length > 0 || row.length > 0) {
    commitRow();
  }
  onProgress?.({ stage: 'parsed', rows: rows.length });
  return rows;
};

/**
 * Fetch and parse Google Sheets CSV export URL without blocking the UI thread.
 * @param {string} sheetUrl - The export CSV URL of the Google Sheet
 * @param {Function} [onProgress] - Optional callback receiving { stage, rows }
 * @returns {Promise<Array>} Array of row objects
 */
export const fetchGoogleSheetsData = async (sheetUrl, onProgress) => {
  try {
    onProgress?.({ stage: 'downloading', rows: 0 });
    const response = await fetch(sheetUrl);
    if (!response.ok) throw new Error("Gagal terhubung ke Google Sheets");

    if (String(sheetUrl).includes('format=csv')) {
      const csvText = await response.text();
      onProgress?.({ stage: 'parsing', rows: 0 });
      await yieldFrame();
      return await parseCsvAsync(csvText, onProgress);
    }

    const arrayBuffer = await response.arrayBuffer();
    const workbook = window.XLSX.read(arrayBuffer, { type: 'array', raw: true });
    const worksheet = workbook.Sheets[workbook.SheetNames[0]];
    return window.XLSX.utils.sheet_to_json(worksheet, { defval: "" });
  } catch (error) {
    console.error("Error fetching Google Sheets:", error);
    throw error;
  }
};

/**
 * Fetch Knowledge Repository data from JSONBin.io
 * @returns {Promise<Array>} Array of knowledge repository items
 */
export const fetchKnowledgeRepo = async () => {
  try {
    const response = await fetch(JSONBIN_URL, {
      method: 'GET',
      headers: { 'X-Master-Key': MASTER_KEY }
    });
    
    if (!response.ok) throw new Error("Gagal mengambil data dari cloud");
    
    const json = await response.json();
    return json.record || []; 
  } catch (error) {
    console.error("Error loading Knowledge Repo from Cloud:", error);
    return []; // Return empty array as fallback so the UI doesn't break
  }
};

/**
 * Save Knowledge Repository data to JSONBin.io
 * @param {Array} data - The updated array of knowledge repository items
 * @returns {Promise<Object>} The API response object
 */
export const saveKnowledgeRepo = async (data) => {
  try {
    const response = await fetch(JSONBIN_URL, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Master-Key': MASTER_KEY
      },
      body: JSON.stringify(data)
    });
    
    if (!response.ok) throw new Error("Gagal menyimpan ke cloud");
    
    return await response.json();
  } catch (error) {
    console.error("Error saving Knowledge Repo to Cloud:", error);
    throw error;
  }
};
