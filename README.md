# DLMS Mini Control (PWA)
Isi: index.html, app.js, style.css, manifest.webmanifest, sw.js, icons/ (ikon dari maskot).
Cara pakai:
1. Upload semua file (satu folder) ke hosting HTTPS gratis (GitHub Pages / Netlify / Cloudflare Pages). Web Bluetooth wajib HTTPS (atau localhost).
2. Buka di Chrome Android, menu ⋮ > Instal aplikasi.
3. Nyalakan Bluetooth di perangkat, ketuk Hubungkan. Tanpa perangkat: Bluetooth > "Coba mode demo".
Butuh firmware v38 (perintah BLE baru "SB" untuk Sub Harmonic).
Uji lokal: `python3 -m http.server` lalu buka http://localhost:8000
Belum teruji di perangkat nyata (hanya mode demo di browser).
