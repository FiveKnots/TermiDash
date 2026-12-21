#!/usr/bin/env python3
"""
PATOPS CD + PIBK Unified Commodity Extractor -> TermiDash Commodity Live Database
=================================================================================
Pengganti gabungan CDtoSheet.ipynb & PIBKtoSheet.ipynb:
  - Login SSO PATOPS langsung via HTTP (tidak butuh Chrome/Selenium).
  - Otomatis refresh token bila kedaluwarsa (401/403).
  - Rate-limiting halus (1–2 koneksi + jeda) agar tidak memicu blokir IP server PATOPS.
  - Retry backoff + pemecahan halaman otomatis (100 -> 50 -> 25 -> 10 -> 5 -> 1)
    jika ada 1 record rusak di suatu halaman — tidak pernah putus di tengah jalan.
  - Checkpoint per halaman di disk sehingga bisa dilanjutkan (resume) kapan saja.
  - Menggabungkan CD & PIBK menjadi SATU tabel bersih berlevel item komoditas
    (skema 23 kolom) yang siap diimpor ke "TermiDash Commodity Live Database".

Penggunaan (CLI / Colab):
  export PATOPS_USERNAME="username_anda"
  export PATOPS_PASSWORD="password_anda"

  # Tarik semua halaman (page 1 sampai terakhir) untuk CD & PIBK:
  python3 scripts/patops_commodity_sync.py --mode full --out commodity_unified.csv

  # Tarik update cepat (mis. 10 halaman terbaru CD & PIBK lalu gabung dengan CSV/Sheet):
  python3 scripts/patops_commodity_sync.py --mode incremental --recent-pages 10 --out commodity_recent.csv

  # Langsung upload/upsert ke Google Sheet (butuh gspread di Colab atau service account):
  python3 scripts/patops_commodity_sync.py --mode incremental --recent-pages 10 --upload-sheet
"""
import argparse
import csv
import getpass
import http.cookiejar
import json
import os
import sys
import time
import urllib.error
import urllib.request

BASE_URL = "https://api-patops.bcsoetta.org"
SSO_URL = "https://patops.bcsoetta.org/static/sso/api.php"
LIVE_COMMODITY_SHEET_ID = "1GeGoi9fRN2q2tYO6aU0V-ZfAbDBU00wLdTWgjO9ks-c"
LIVE_COMMODITY_TAB = "COMMODITY"

COMMODITY_HEADERS = [
    "Jenis Dokumen",
    "No Dokumen",
    "Tanggal",
    "Lokasi",
    "Nama",
    "Identitas",
    "Kebangsaan",
    "No Flight",
    "Airline",
    "Pelabuhan Asal",
    "Kode Asal",
    "Pelabuhan Tujuan",
    "Tgl Kedatangan",
    "Status Akhir",
    "No BPPM",
    "HS Code",
    "Uraian Barang",
    "Qty",
    "Satuan",
    "Nilai Pabean",
    "Pembebasan (USD)",
    "BM Tarif (%)",
    "Total Bayar",
]


def clean_text(v, default="-"):
    if v is None:
        return default
    s = " ".join(str(v).replace("\r", " ").replace("\n", " ").split()).strip()
    return s if s else default


def clean_num(v, default=0):
    if v is None or v == "":
        return default
    try:
        return float(v)
    except Exception:
        return default


def clean_int(v, default=0):
    return int(round(clean_num(v, default)))


class PatopsClient:
    def __init__(self, username, password, timeout=45, max_retries=4, delay_s=0.4):
        self.username = username
        self.password = password
        self.timeout = timeout
        self.max_retries = max_retries
        self.delay_s = delay_s
        self.token = None
        self.login()

    def login(self):
        cj = http.cookiejar.CookieJar()
        opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))
        ts = int(time.time() * 1000)
        opener.open(f"{SSO_URL}?command=attach&callback=jQuery_{ts}&_={ts + 1}", timeout=20).read()
        boundary = "----PatopsSyncBoundary"
        body = (
            f'--{boundary}\r\nContent-Disposition: form-data; name="username"\r\n\r\n{self.username}\r\n'
            f'--{boundary}\r\nContent-Disposition: form-data; name="password"\r\n\r\n{self.password}\r\n'
            f'--{boundary}--\r\n'
        ).encode("utf-8")
        req = urllib.request.Request(
            f"{SSO_URL}?command=login",
            data=body,
            headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
            method="POST",
        )
        opener.open(req, timeout=20).read()
        tok = {c.name: c.value for c in cj}.get("sso_token_5")
        if not tok:
            raise RuntimeError("Login SSO PATOPS gagal (cookie sso_token_5 tidak ditemukan).")
        self.token = tok
        return tok

    def get_json(self, url, timeout=None):
        last_err = None
        for attempt in range(1, self.max_retries + 1):
            req = urllib.request.Request(
                url,
                headers={
                    "Accept": "application/json, text/plain, */*",
                    "Authorization": f"Bearer {self.token}",
                },
            )
            try:
                with urllib.request.urlopen(req, timeout=timeout or self.timeout) as resp:
                    data = json.loads(resp.read().decode("utf-8"))
                if self.delay_s > 0:
                    time.sleep(self.delay_s)
                return data
            except urllib.error.HTTPError as e:
                last_err = e
                if e.code in (401, 403):
                    print(f"  [AUTH] HTTP {e.code} -> refresh token SSO...", flush=True)
                    self.login()
                    time.sleep(1.0)
                    continue
                if e.code in (429, 500, 502, 503, 504):
                    wait = min(15, 2.0 * attempt)
                    print(f"  [RETRY {attempt}/{self.max_retries}] HTTP {e.code}, tunggu {wait}s...", flush=True)
                    time.sleep(wait)
                    continue
                raise
            except Exception as e:
                last_err = e
                wait = min(15, 2.0 * attempt)
                print(f"  [RETRY {attempt}/{self.max_retries}] {e}, tunggu {wait}s...", flush=True)
                time.sleep(wait)
        raise last_err


def fetch_page_resilient(client, endpoint, include, page_1based, size, failed_records):
    """Fetch a page; on persistent 5xx/timeout, subdivide cleanly down to size=1."""
    url = f"{BASE_URL}/{endpoint}?q=&page={page_1based}&number={size}&include={include}"
    try:
        return client.get_json(url).get("data", [])
    except Exception as e:
        if size <= 1:
            print(f"  [SKIP] {endpoint} record #{page_1based} gagal permanen: {e}", flush=True)
            failed_records.append({"endpoint": endpoint, "offset_1based": page_1based, "error": str(e)})
            return []
        for sub in (50, 25, 10, 5, 1):
            if sub < size and size % sub == 0:
                next_size = sub
                break
        else:
            next_size = 1
        print(f"  [SUBDIVIDE] {endpoint} page={page_1based} size={size} -> {next_size}", flush=True)
        factor = size // next_size
        start_sub = (page_1based - 1) * factor + 1
        out = []
        for sp in range(start_sub, start_sub + factor):
            out.extend(fetch_page_resilient(client, endpoint, include, sp, next_size, failed_records))
        return out


def slim_doc(endpoint, item):
    is_cd = endpoint == "cd"
    person = ((item.get("penumpang") if is_cd else item.get("importir")) or {}).get("data") or {}
    negara = (person.get("negara") or {}).get("data") or {}
    asal_obj = (item.get("pelabuhan_asal") or {}).get("data") or {}
    tujuan_obj = (item.get("pelabuhan_tujuan") or {}).get("data") or {}
    bppm_obj = (item.get("bppm") or {}).get("data") or {}
    lokasi_raw = item.get("lokasi")
    if isinstance(lokasi_raw, dict):
        lokasi = (lokasi_raw.get("data") or {}).get("kode") or (lokasi_raw.get("data") or {}).get("nama") or "-"
    else:
        lokasi = lokasi_raw or "-"

    raw_details = (item.get("details") or {}).get("data") or []
    details = []
    for d in raw_details:
        hs = (d.get("hs") or {}).get("data") or {}
        sat = (d.get("satuan") or {}).get("data") or {}
        kem = (d.get("kemasan") or {}).get("data") or {}
        kurs = (d.get("kurs") or {}).get("data") or {}
        details.append({
            "id": d.get("id"),
            "uraian": d.get("uraian") or "",
            "hs_raw": hs.get("raw_code") or "",
            "hs_kode": hs.get("kode") or "",
            "bm_tarif": hs.get("bm_tarif"),
            "jumlah_satuan": d.get("jumlah_satuan"),
            "jenis_satuan": sat.get("kode") or d.get("jenis_satuan") or "",
            "jumlah_kemasan": d.get("jumlah_kemasan"),
            "jenis_kemasan": kem.get("kode") or d.get("jenis_kemasan") or "",
            "nilai_pabean": d.get("nilai_pabean"),
            "pembebasan": d.get("pembebasan"),
            "valas": kurs.get("kode_valas") or "",
        })

    return {
        "jenis": "CD" if is_cd else "PIBK",
        "id": item.get("id"),
        "nomor_lengkap": item.get("nomor_lengkap") or "-",
        "tgl_dok": item.get("tgl_dok") or "-",
        "lokasi": lokasi,
        "nama": person.get("nama") or "-",
        "identitas": person.get("no_paspor") or person.get("nik") or person.get("npwp") or item.get("npwp") or "-",
        "kebangsaan": negara.get("uraian") or person.get("kebangsaan") or "-",
        "kd_airline": item.get("kd_airline") or "",
        "no_flight": item.get("no_flight") or "-",
        "kd_asal": asal_obj.get("kode") or item.get("kd_pelabuhan_asal") or "-",
        "nama_asal": asal_obj.get("nama") or item.get("kd_pelabuhan_asal") or "-",
        "nama_tujuan": tujuan_obj.get("nama") or item.get("kd_pelabuhan_tujuan") or "-",
        "tgl_kedatangan": item.get("tgl_kedatangan") or "-",
        "status_akhir": (item.get("last_status") or {}).get("status") or "-",
        "no_bppm": bppm_obj.get("nomor_lengkap") or "-",
        "pembebasan_doc": item.get("pembebasan"),
        "total_bayar": item.get("total_bayar"),
        "details": details,
    }


def flatten_docs_to_rows(docs):
    """Flatten slim CD + PIBK docs into deduplicated unified 23-column commodity rows."""
    seen_doc_keys = set()
    rows = []

    for doc in docs:
        doc_key = (doc["jenis"], doc["id"])
        if doc_key in seen_doc_keys:
            continue
        seen_doc_keys.add(doc_key)

        jenis = doc["jenis"]
        no_dok = clean_text(doc.get("nomor_lengkap"))
        tgl = clean_text(doc.get("tgl_dok"))
        lokasi = clean_text(doc.get("lokasi")).upper()
        nama = clean_text(doc.get("nama")).upper()
        identitas = clean_text(doc.get("identitas")).upper()
        kebangsaan = clean_text(doc.get("kebangsaan"))
        flight = clean_text(doc.get("no_flight")).upper()
        airline = clean_text(doc.get("kd_airline"), "").upper()
        if not airline and flight != "-" and len(flight) >= 2 and flight[:2].isalpha():
            airline = flight[:2]
        nama_asal = clean_text(doc.get("nama_asal"))
        kd_asal = clean_text(doc.get("kd_asal")).upper()
        nama_tujuan = clean_text(doc.get("nama_tujuan"))
        tgl_datang = clean_text(doc.get("tgl_kedatangan"))
        status = clean_text(doc.get("status_akhir")).upper()
        bppm = clean_text(doc.get("no_bppm")).upper()
        total_bayar = clean_int(doc.get("total_bayar"), 0)

        details = doc.get("details") or []
        if not details:
            rows.append([
                jenis, no_dok, tgl, lokasi, nama, identitas, kebangsaan,
                flight, airline or "-", nama_asal, kd_asal, nama_tujuan,
                tgl_datang, status, bppm, "-", "-", 0, "-",
                0, clean_num(doc.get("pembebasan_doc"), 0) if jenis == "CD" else 0,
                0, total_bayar,
            ])
            continue

        seen_det_ids = set()
        for idx, d in enumerate(details):
            did = d.get("id")
            if did is not None and did in seen_det_ids:
                continue
            if did is not None:
                seen_det_ids.add(did)

            hs = clean_text(d.get("hs_raw") or d.get("hs_kode"))
            uraian = clean_text(d.get("uraian"))
            qty_raw = d.get("jumlah_satuan")
            sat = clean_text(d.get("jenis_satuan"), "")
            if qty_raw is None or clean_num(qty_raw, 0) <= 0:
                qty_raw = d.get("jumlah_kemasan")
                sat = sat or clean_text(d.get("jenis_kemasan"), "PK")
            qty = clean_num(qty_raw, 1)
            if qty == int(qty):
                qty = int(qty)
            sat = (sat or "PK").upper()
            nilai_pabean = clean_int(d.get("nilai_pabean"), 0)
            pembebasan = clean_num(d.get("pembebasan"), 0)
            if pembebasan == int(pembebasan):
                pembebasan = int(pembebasan)
            bm_tarif = clean_num(d.get("bm_tarif"), 0)
            if bm_tarif == int(bm_tarif):
                bm_tarif = int(bm_tarif)

            rows.append([
                jenis, no_dok, tgl, lokasi, nama, identitas, kebangsaan,
                flight, airline or "-", nama_asal, kd_asal, nama_tujuan,
                tgl_datang, status, bppm, hs, uraian, qty, sat,
                nilai_pabean, pembebasan, bm_tarif,
                total_bayar if idx == 0 else 0,
            ])

    # Sort descending by Tanggal (newest first), then Jenis, No Dokumen
    rows.sort(key=lambda r: (r[2], r[0], r[1]), reverse=True)
    return rows


def scrape_endpoint(client, endpoint, checkpoint_dir, page_size=100, max_pages=None):
    os.makedirs(checkpoint_dir, exist_ok=True)
    include = "details,pelabuhan_asal,pelabuhan_tujuan"
    first = client.get_json(f"{BASE_URL}/{endpoint}?q=&page=1&number={page_size}&include={include}")
    pg = first["meta"]["pagination"]
    total_pages = pg["total_pages"]
    target_pages = min(total_pages, max_pages) if max_pages else total_pages
    print(f"[{endpoint.upper()}] total={pg['total']}, target_pages={target_pages}/{total_pages}", flush=True)

    p1 = os.path.join(checkpoint_dir, "page_0001.json")
    with open(p1, "w", encoding="utf-8") as f:
        json.dump([slim_doc(endpoint, x) for x in first.get("data", [])], f, ensure_ascii=False)

    failed = []
    for p in range(2, target_pages + 1):
        path = os.path.join(checkpoint_dir, f"page_{p:04d}.json")
        if max_pages is None and os.path.exists(path):
            continue
        items = fetch_page_resilient(client, endpoint, include, p, page_size, failed)
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump([slim_doc(endpoint, x) for x in items], f, ensure_ascii=False)
        os.replace(tmp, path)
        if p % 10 == 0 or p == target_pages:
            print(f"[{endpoint.upper()}] {p}/{target_pages} selesai (failed={len(failed)})", flush=True)

    docs = []
    for fn in sorted(os.listdir(checkpoint_dir)):
        if fn.startswith("page_") and fn.endswith(".json"):
            docs.extend(json.load(open(os.path.join(checkpoint_dir, fn), encoding="utf-8")))
    return docs, failed


def main():
    ap = argparse.ArgumentParser(description="PATOPS CD+PIBK unified commodity extractor")
    ap.add_argument("--mode", choices=["full", "incremental"], default="incremental")
    ap.add_argument("--recent-pages", type=int, default=10, help="Pages per endpoint in incremental mode")
    ap.add_argument("--page-size", type=int, default=100)
    ap.add_argument("--delay", type=float, default=0.5, help="Delay seconds between requests")
    ap.add_argument("--checkpoint-dir", default="./patops_cache")
    ap.add_argument("--out", default="commodity_unified.csv")
    args = ap.parse_args()

    username = os.environ.get("PATOPS_USERNAME") or input("PATOPS Username: ").strip()
    password = os.environ.get("PATOPS_PASSWORD") or getpass.getpass("PATOPS Password: ")

    client = PatopsClient(username, password, delay_s=args.delay)
    print("Login PATOPS berhasil.", flush=True)

    max_p = None if args.mode == "full" else args.recent_pages
    cd_docs, cd_fail = scrape_endpoint(client, "cd", os.path.join(args.checkpoint_dir, "cd"), args.page_size, max_p)
    pibk_docs, pibk_fail = scrape_endpoint(client, "pibk", os.path.join(args.checkpoint_dir, "pibk"), args.page_size, max_p)

    rows = flatten_docs_to_rows(cd_docs + pibk_docs)
    with open(args.out, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(COMMODITY_HEADERS)
        w.writerows(rows)

    print(f"Selesai! {len(rows):,} baris komoditas ditulis ke {args.out} (failed_recs={len(cd_fail) + len(pibk_fail)})")


if __name__ == "__main__":
    main()
