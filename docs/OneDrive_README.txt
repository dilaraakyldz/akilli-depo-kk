GEP1020 – Akıllı Depo Kalite Kontrol Sistemi
Eğitim Verisi Klasörü
=============================================

Bu klasördeki tüm fotoğraflar proje sahibi tarafından gerçek paketlerle çekilmiştir.
Hazır (internetten alınmış) veri seti kullanılmamıştır.

KLASÖRLER
- egitim/  : Teachable Machine modelini eğitmek için kullanılan fotoğraflar
- test/    : Modeli test etmek için ayrılan fotoğraflar (eğitimde KULLANILMADI)
             Test paketleri eğitimdeki paketlerden farklıdır.

SINIFLAR VE ETİKETLEME KURALI
1. Acik    : Mühür, bant veya kapak açık ya da kesilmiş (hasar olsa bile bu sınıf önceliklidir)
2. Hasarli : Ambalaj kapalı ama ezik, yırtık, delik veya ıslak
3. Saglam  : Ambalaj kapalı ve kusursuz

ÇEKİM KOŞULLARI
- Farklı açılar, mesafeler, ışık koşulları (gün ışığı / lamba) ve zeminler
- Kargo etiketlerindeki kişisel bilgiler (ad, adres, telefon, barkod) gizlenmiştir

FOTOĞRAF SAYILARI (doldurulacak)
                egitim    test
Saglam          ____      ____
Hasarli         ____      ____
Acik            ____      ____

Çekim tarihleri: __________
Hazırlayan: __________
