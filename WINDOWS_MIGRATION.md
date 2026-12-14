# Panduan Migrasi & Menjalankan Meri App Builder di Windows

Dokumen ini menjelaskan langkah-langkah memindahkan source code **Meri App Builder** dari lingkungan Google AI Studio ke komputer Windows 10/11 (64-bit) untuk menjalankan aplikasi desktop Electron dan seluruh Build Engine secara native & lokal.

---

## 1. Prasyarat di Komputer Windows

### Wajib untuk Menjalankan Aplikasi Desktop & Build Windows (.exe)
1. **Windows 10 atau Windows 11 (x64)**
2. **Node.js 20 LTS atau 22 LTS** — unduh dari <https://nodejs.org/> (termasuk `npm` dan `npx`)
3. **Git** (opsional, jika memindahkan project via repository)
4. **C++ Build Tools** (hanya dibutuhkan jika prebuilt binary `better-sqlite3` untuk ABI Electron tidak tersedia otomatis — pasang melalui *Visual Studio Build Tools* dengan workload *Desktop development with C++* + Python 3)

### Tambahan Khusus Target Android (APK / AAB)
1. **Java JDK 17 atau 21** (disarankan Eclipse Temurin dari <https://adoptium.net/>)
2. **Android Studio** (<https://developer.android.com/studio>) dengan komponen SDK Manager:
   - **Android SDK Platform** (API 34 atau terbaru)
   - **Android SDK Build-Tools** (`>= 34.0.0`)
   - **Android SDK Platform-Tools** (`adb`)
3. Set variabel lingkungan Windows (atau isi langsung di menu **Settings** aplikasi):
   - `JAVA_HOME` (contoh: `C:\Program Files\Eclipse Adoptium\jdk-21.x.x-hotspot`)
   - `ANDROID_HOME` (contoh: `C:\Users\<Username>\AppData\Local\Android\Sdk`)

---

## 2. Memindahkan Project ke Komputer Windows

1. Ekspor/unduh source code project dari Google AI Studio (sebagai file ZIP) atau `git clone` ke komputer Windows.
2. Ekstrak ke folder lokal Windows, misalnya:
   ```text
   D:\Projects\meri-app-builder
   ```
3. Pastikan folder/file sementara sandbox seperti `node_modules/`, `dist/`, `dist-electron/`, `release/`, `.meri-studio/`, `.aistudio/`, dan `bun.lock` tidak perlu disalin dari container Linux. Gunakan `package.json` dan `package-lock.json` yang sudah tersedia.

---

## 3. Instalasi Dependency & Menjalankan Aplikasi

Buka **PowerShell** atau **Command Prompt (CMD)** di folder project (`D:\Projects\meri-app-builder`):

### A. Install Dependency Project (Termasuk Electron & Electron Builder)
```powershell
npm install
```
> **Catatan:** Paket `electron` dan `electron-builder` tercantum di `devDependencies` pada `package.json`. Perintah `npm install` di Windows akan mengunduh binary Electron Windows secara lokal dan menginstal modul native `better-sqlite3`.

### B. Sinkronisasi ABI Native Module untuk Electron (`better-sqlite3`)
Jika muncul error `NODE_MODULE_VERSION mismatch` pada `better-sqlite3` saat menjalankan `electron:dev`, jalankan:
```powershell
npm run electron:rebuild
```

### C. Menjalankan Mode Development Desktop Electron
```powershell
npm run electron:dev
```
Script `scripts/electron-dev.mjs` akan:
1. Mengompilasi `electron/main.ts` -> `dist-electron/main.mjs` dan `electron/preload.ts` -> `dist-electron/preload.cjs`.
2. Menjalankan Vite dev server lokal (`http://127.0.0.1:5173`).
3. Membuka jendela desktop **Meri App Builder** secara native di Windows.

*(Mode preview browser Express tetap tersedia lewat `npm run dev` pada port `3000` jika diperlukan.)*

### D. Build Produksi Frontend + Packaging Installer Windows (.exe)
Untuk menguji build frontend saja:
```powershell
npm run build
```

Untuk menghasilkan installer Windows (**NSIS Setup `.exe`** dan **Portable `.exe`**) dari **Meri App Builder** sendiri:
```powershell
npm run electron:build
```
Hasil installer dan executable dapat ditemukan di folder:
```text
release\Meri-App-Builder-Setup-1.0.0-x64.exe
release\Meri-App-Builder-Portable-1.0.0-x64.exe
```

---

## 4. Lokasi Penyimpanan Data & SQLite Lokal

Saat berjalan melalui Electron di Windows, **Meri App Builder** tidak memakai folder container sementara. Data disimpan secara permanen di direktori profil Windows pengguna:

- **Database SQLite:** `%APPDATA%\Meri App Builder\meri-studio-data\meri-studio.db`
- **Workspace Impor ZIP / Starter:** `%APPDATA%\Meri App Builder\meri-studio-data\workspaces\`
- **Artefak Hasil Build:** `%APPDATA%\Meri App Builder\meri-studio-data\artifacts\`
- **Cache Offline (npm / Gradle / Electron):** `%APPDATA%\Meri App Builder\meri-studio-data\cache\`
- **Log Build (`.jsonl`):** `%APPDATA%\Meri App Builder\meri-studio-data\logs\`

Seluruh path ini dapat disesuaikan dari tab **Settings** di dalam aplikasi.

---

## 5. Troubleshooting Umum di Windows

1. **Error `Cannot extract ... winCodeSign` saat `npm run electron:build`**  
   Aktifkan **Windows Developer Mode** (*Settings -> System -> For developers -> Developer Mode*) atau jalankan terminal sebagai Administrator agar `7zip` dapat membuat symbolic link saat `electron-builder` menyiapkan resource Windows.
2. **Error `The module '...better_sqlite3.node' was compiled against a different Node.js version`**  
   Jalankan `npm run electron:rebuild` agar `better-sqlite3` dibangun ulang mengikuti ABI Electron yang terpasang.
3. **Android Build gagal karena `JAVA_HOME` atau `ANDROID_HOME` tidak ditemukan**  
   Buka menu **Dependencies** untuk memeriksa path yang terdeteksi, lalu masukkan lokasi JDK dan Android SDK di menu **Settings** dan klik **Save Settings**.
