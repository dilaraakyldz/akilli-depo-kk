# Akıllı Depo Kalite Kontrol Sistemi

GEP1020 Herkes için Yapay Zekâ · Final Projesi · İşletme Mühendisliği

Depoya gelen paketlerin ambalaj durumunu kamera görüntüsünden **Sağlam / Hasarlı / Açık** olarak sınıflandıran web uygulaması. Model, gerçek paket fotoğraflarıyla **Google Teachable Machine** üzerinde eğitilmiştir. Tahmin, tarayıcıda **TensorFlow.js** ile yapılır; görüntüler hiçbir sunucuya gönderilmez.

## Özellikler
- Kamera ile çekim veya fotoğraf yükleme (sürükle-bırak)
- Sınıf, güven oranı ve tüm sınıfların olasılıkları
- Düşük güvenli (< %60) tahminlerde "Belirsiz" uyarısı
- Sonuca göre önerilen depo işlemi (kabul, hasar tutanağı, karantina)
- Mal kabul kayıtları, sınıf bazlı sayaçlar ve CSV dışa aktarma

## Yapı
```
index.html          Uygulama
css/style.css       Tasarım
js/app.js           Kamera, yükleme, tahmin, kayıtlar
model/              Teachable Machine çıktısı (model.json, metadata.json, weights.bin)
tools/degerlendirme.html   Test klasörüyle doğruluk ve karışıklık matrisi
tools/veri_hazirla.py      Ham fotoğrafları düzenleme ve paket bazlı eğitim/test ayrımı
```

## Yerelde çalıştırma
```
python -m http.server 8000
```
Ardından http://localhost:8000 adresini açın.
