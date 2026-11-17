# Panduan Konfigurasi Produksi & Environment Variables · Selada Keriting Monitor

Dokumen ini berisi panduan resmi untuk mempersiapkan deployment produksi **Selada Keriting Smart Monitor (Kelompok 5)** ke Vercel Serverless dan Firebase RTDB.

---

## 1. Daftar Environment Variables Wajib

Konfigurasikan seluruh variabel lingkungan berikut pada **Vercel Dashboard -> Project Settings -> Environment Variables** untuk lingkungan `Production`, `Preview`, dan `Development`:

| Nama Variabel | Wajib / Opsional | Deskripsi & Format | Lokasi Pengambilan |
| :--- | :--- | :--- | :--- |
| `BLOB_READ_WRITE_TOKEN` | **Wajib** | Token Read-Write Vercel Blob untuk penyimpanan berkas citra asli, mask, dan overlay (`vercel_blob_rw_...`). | Vercel Dashboard -> Storage -> Create/Select Blob Store -> `.env.local` tab. |
| `FIREBASE_RTDB_URL` | **Wajib** | URL basis data Firebase Realtime Database. Format: `https://<project-id>-default-rtdb.asia-southeast1.firebasedatabase.app` (tanpa garis miring di akhir). | Firebase Console -> Project Settings -> Realtime Database URL. |
| `CAPTURE_SHARED_TOKEN` | **Wajib** | Token rahasia pra-bagi (Pre-Shared Key / PSK) untuk otentikasi fail-closed antara ESP32-CAM, skrip scheduler, dan endpoint Vercel (`/api/kelompok5/capture` & `/api/kelompok5/dataset`). | Dibuat mandiri (string acak minimal 32 karakter hexadecimal/alphanumeric). |
| `FIREBASE_AUTH_TOKEN` | Opsional | Database secret atau token otentikasi admin jika Firebase RTDB dikonfigurasi dengan aturan ketat `auth != null`. | Firebase Console -> Project Settings -> Service Accounts -> Database Secrets. |
| `CALIB_FACTOR_MM_PER_PX` | Opsional | Faktor kalibrasi kamera tetap (misalnya `0.25` mm per piksel). Jika dikosongkan, sistem menyajikan data fisik dalam satuan piksel (`px`) secara jujur. | Ditentukan melalui pengukuran objek kalibrasi pada dudukan kamera tetap. |

> [!CAUTION]
> **Keamanan Kredensial**: Jangan pernah melakukan *hardcode*, commit, atau mencetak nilai token rahasia ke dalam berkas repositori publik atau log konsol.

---

## 2. Langkah Konfigurasi Firebase RTDB

1. Buka [Firebase Console](https://console.firebase.google.com/) dan pilih project **Selada Keriting Monitor**.
2. Masuk ke menu **Build -> Realtime Database**.
3. Pastikan lokasi database berada di region terdekat: `asia-southeast1` (Singapura).
4. Atur **Security Rules** agar mengizinkan pembacaan publik aman pada node telemetri kelompok dan membatasi penulisan hanya untuk entitas terotentikasi:
   ```json
   {
     "rules": {
       "kelompok5": {
         ".read": true,
         ".write": "auth != null",
         "locks": {
           ".write": "auth != null"
         }
       }
     }
   }
   ```
5. Salin URL database ke environment variable `FIREBASE_RTDB_URL`.

---

## 3. Langkah Konfigurasi Vercel Blob Storage

1. Buka dashboard proyek di [Vercel](https://vercel.com/).
2. Masuk ke tab **Storage**, lalu klik **Create Database** dan pilih **Blob**.
3. Beri nama store (misal: `selada-growth-images`).
4. Setelah store aktif, buka tab **Settings** atau **Quickstart**, salin token `BLOB_READ_WRITE_TOKEN`, lalu simpan di Environment Variables proyek.

---

## 4. Konfigurasi Firmware ESP32-CAM

Agar modul ESP32-CAM dapat mengunggah citra secara mandiri ke backend Vercel:
1. Buka firmware [`firmware/esp32cam_kelompok5_autonomous/esp32cam_kelompok5_autonomous.ino`](file:///storage/emulated/0/Documents/selada-workspace/firmware/esp32cam_kelompok5_autonomous/esp32cam_kelompok5_autonomous.ino).
2. Perbarui konstanta jaringan dan otentikasi (nama variabel di bawah ini persis seperti pada sketch):
   ```c
   // Uplink target: arahkan ke endpoint Vercel HTTPS (bukan IP LAN) bila memakai backend serverless
   static const char RECEIVER_URL[]          PROGMEM = "https://proyek-selada.vercel.app/api/kelompok5/capture";
   // PSK wajib: harus identik dengan CAPTURE_SHARED_TOKEN di Environment Variables Vercel.
   // Tanpa nilai ini endpoint fail-closed akan membalas HTTP 401 untuk SETIAP unggahan.
   static const char CAPTURE_SHARED_TOKEN[]  PROGMEM = "NILAI_CAPTURE_SHARED_TOKEN_ANDA";
   // Fallback kredensial Wi-Fi (dipakai hanya bila Preferences/NVS masih kosong; kredensial
   // utama disimpan melalui portal konfigurasi AP "DAUN KERITING" dan disimpan di NVS).
   static const char WIFI_SSID_DEFAULT[]     PROGMEM = "NAMA_WIFI_ANDA";
   static const char WIFI_PASS_DEFAULT[]     PROGMEM = "PASSWORD_WIFI_ANDA";
   ```
   > **Catatan**: sketch tidak memiliki variabel `VERCEL_HOST` maupun `SHARED_TOKEN`; jangan menambahkannya.
   > Untuk receiver LAN Python (`scripts/scheduler_daemon.py --receiver`) biarkan
   > `CAPTURE_SHARED_TOKEN` kosong dan arahkan `RECEIVER_URL` ke alamat IPv4 server LAN.
3. Lakukan kompilasi dan flash firmware ke ESP32-CAM menggunakan Arduino IDE / ESP-IDF.

---

## 5. Status Kompatibilitas Model CNN & Serverless Vercel

- **Berkas Model**: Berkas `models/model_selada_v2.h5` (11.5 MB) telah dipaketkan ke dalam repositori bersama `class_names.json`, `metadata.json`, dan `evaluation.json`.
- **Dependensi Serverless**: Berkas [`requirements.txt`](file:///storage/emulated/0/Documents/selada-workspace/requirements.txt) sengaja dipertahankan ringan (`numpy`, `Pillow`, `h5py`) agar ukuran bundle serverless Vercel tetap jauh di bawah batas keras Vercel (250 MB). **`h5py` WAJIB ada**: tanpa `h5py` layer klasifikasi (`dense_4`/`dense_5`) pada `model_selada_v2.h5` tidak dapat dibaca dan adapter akan selalu melaporkan `BELUM ADA MODEL`. Runtime C++ TensorFlow tetap opsional.
- **Catatan Inferensi Serverless**: Di lingkungan serverless tanpa runtime C++ TensorFlow, adapter Python menjalankan linear classification head projection (membaca bobot Dense dari berkas HDF5 melalui `h5py`, lalu mengeksekusi proyeksi affine dengan NumPy). Untuk inferensi konvolusi penuh tanpa batas kuota serverless, disarankan menggunakan format terkonversi TFLite (`tflite_runtime`) atau inferensi sisi peramban (*client-side*) via TensorFlow.js.
