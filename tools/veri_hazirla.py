"""
Akıllı Depo Kalite Kontrol – eğitim verisi hazırlama aracı

Ham fotoğrafları alır; döndürmeyi düzeltir, kişisel meta veriyi (GPS, cihaz bilgisi)
siler, yeniden boyutlandırır, yinelenenleri atar ve PAKET BAZINDA eğitim/test olarak ayırır.

Girdi (varsayılan C:\\Users\\MSI\\akilli-depo-kk-veri\\ham):
    ham/Saglam/   ham/Hasarli/   ham/Acik/
  Her sınıf klasöründe iki düzenden biri olabilir:
    a) Alt klasör yok  -> fotoğraflar çekim saatine göre sıralanır; aralarında
       --ara saniyeden (varsayılan 25 sn) uzun boşluk olan seriler ayrı paket sayılır.
    b) Alt klasörler var -> her alt klasör bir paket sayılır (en güvenilir yöntem).

Çıktı (varsayılan C:\\Users\\MSI\\akilli-depo-kk-veri\\GEP1020_AkilliDepoKK_Veri):
    egitim/Saglam/saglam_001.jpg ...   test/Saglam/saglam_t001.jpg ...
    README.txt (sayılar doldurulmuş)   paket_listesi.csv

Kullanım:
    python tools/veri_hazirla.py
    python tools/veri_hazirla.py --test-orani 0.2 --ara 25
"""
import argparse
import csv
import datetime as dt
import hashlib
import random
import re
import shutil
import sys
import unicodedata
from pathlib import Path

try:
    from PIL import Image, ImageOps
except ImportError:
    sys.exit("Pillow kurulu değil:  python -m pip install --user pillow pillow-heif")

try:
    import pillow_heif
    pillow_heif.register_heif_opener()
    HEIC = True
except ImportError:
    HEIC = False

VERI_KOK = Path(r"C:\Users\MSI\akilli-depo-kk-veri")
SINIFLAR = [("saglam", "Saglam"), ("hasarli", "Hasarli"), ("acik", "Acik")]
UZANTILAR = {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".heic", ".heif"}
MIN_EGITIM = 50
MIN_TEST = 10


def normalize(s: str) -> str:
    s = s.lower().translate(str.maketrans("ğüşıöçİ", "gusiocı"))
    s = unicodedata.normalize("NFD", s)
    return "".join(c for c in s if c.isalnum() and not unicodedata.combining(c))


def cekim_zamani(path: Path, img: Image.Image) -> float:
    try:
        exif = img.getexif()
        raw = exif.get_ifd(0x8769).get(36867) or exif.get(306)  # DateTimeOriginal / DateTime
        if raw:
            return dt.datetime.strptime(str(raw).strip()[:19], "%Y:%m:%d %H:%M:%S").timestamp()
    except Exception:
        pass
    return None  # EXIF yok (ör. WhatsApp ile aktarılmış)


def dosya_sirasi(path: Path):
    """WhatsApp adlarından gönderim sırası: 'WhatsApp Image 2026-12-11 at 19.41.32 (2).jpeg'"""
    m = re.search(r"(\d{4}-\d{2}-\d{2}) at (\d+)\.(\d+)\.(\d+)(?: \((\d+)\))?", path.name)
    if m:
        return (m.group(1), int(m.group(2)), int(m.group(3)), int(m.group(4)), int(m.group(5) or 0), path.name)
    return ("", 0, 0, 0, 0, path.name)


def oku(path: Path, uzun_kenar: int):
    """Görüntüyü açar, döndürmeyi düzeltir, küçültür. (görüntü, zaman, özet) döner."""
    with Image.open(path) as im:
        zaman = cekim_zamani(path, im)
        im = ImageOps.exif_transpose(im).convert("RGB")
        im.thumbnail((uzun_kenar, uzun_kenar), Image.LANCZOS)
        im = im.copy()  # meta veri taşımayan temiz kopya
    ozet = hashlib.md5(im.resize((32, 32)).tobytes()).hexdigest()
    return im, zaman, ozet


def sinif_klasoru(ham: Path, anahtar: str):
    if not ham.exists():
        return None
    for d in ham.iterdir():
        if d.is_dir() and normalize(d.name) == anahtar:
            return d
    return None


def paketlere_ayir(klasor: Path, ara_sn: float, uzun_kenar: int, uyarilar: list, blok: int = 4):
    """Paket listesi döner: [{'ad':..., 'goruntuler':[(img, kaynak_yol), ...]}]"""
    alt = sorted([d for d in klasor.iterdir() if d.is_dir()])
    goruldu = set()

    def yukle(dosyalar):
        sonuc = []
        for f in dosyalar:
            if f.suffix.lower() not in UZANTILAR:
                continue
            if f.suffix.lower() in {".heic", ".heif"} and not HEIC:
                uyarilar.append(f"HEIC desteklenmiyor, atlandı: {f.name}")
                continue
            try:
                im, zaman, ozet = oku(f, uzun_kenar)
            except Exception as e:
                uyarilar.append(f"Açılamadı, atlandı: {f.name} ({e.__class__.__name__})")
                continue
            if ozet in goruldu:
                uyarilar.append(f"Yinelenen fotoğraf atlandı: {f.name}")
                continue
            goruldu.add(ozet)
            if min(im.size) < 224:
                uyarilar.append(f"Çok küçük görüntü ({im.size[0]}x{im.size[1]}): {f.name}")
            sonuc.append((zaman, im, f))
        return sonuc

    if alt:
        paketler = []
        for d in alt:
            g = yukle(sorted(d.rglob("*")))
            if g:
                paketler.append({"ad": d.name, "goruntuler": [(im, f) for _, im, f in sorted(g, key=lambda x: x[0])]})
        kok_dosyalar = [f for f in klasor.iterdir() if f.is_file() and f.suffix.lower() in UZANTILAR]
        if kok_dosyalar:
            uyarilar.append(f"{klasor.name}: alt klasör kullanıldığı için kökteki {len(kok_dosyalar)} dosya atlandı.")
        return paketler

    g = yukle(sorted(klasor.iterdir()))
    if g and all(z is None for z, _, _ in g):
        # Çekim saati yok: gönderim sırasına göre art arda gelen fotoğraflar aynı blokta tutulur
        g.sort(key=lambda x: dosya_sirasi(x[2]))
        uyarilar.append(f"{klasor.name}: çekim saati yok (WhatsApp?); ardışık {blok}'lü bloklarla ayrıldı.")
        return [{"ad": f"blok_{i // blok + 1:02d}", "goruntuler": [(im, f) for _, im, f in g[i:i + blok]]}
                for i in range(0, len(g), blok)]
    g = [(z if z is not None else f.stat().st_mtime, im, f) for z, im, f in g]
    g.sort(key=lambda x: x[0])
    paketler, onceki = [], None
    for zaman, im, f in g:
        if onceki is None or zaman - onceki > ara_sn:
            paketler.append({"ad": f"seri_{len(paketler) + 1:02d}", "goruntuler": []})
        paketler[-1]["goruntuler"].append((im, f))
        onceki = zaman
    return paketler


def main():
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    ap = argparse.ArgumentParser(description="Eğitim verisini düzenler ve paket bazında eğitim/test ayırır.")
    ap.add_argument("--ham", type=Path, default=VERI_KOK / "ham")
    ap.add_argument("--cikti", type=Path, default=VERI_KOK / "GEP1020_AkilliDepoKK_Veri")
    ap.add_argument("--test-orani", type=float, default=0.2, help="Teste ayrılacak paket oranı (vars. 0.2)")
    ap.add_argument("--ara", type=float, default=25, help="Paket ayırma için saniye cinsinden çekim arası (vars. 25)")
    ap.add_argument("--blok", type=int, default=4, help="Çekim saati yoksa ardışık kaç fotoğraf bir paket sayılsın (vars. 4)")
    ap.add_argument("--boyut", type=int, default=960, help="Uzun kenar piksel (vars. 1024)")
    ap.add_argument("--tohum", type=int, default=1020)
    a = ap.parse_args()

    if not a.ham.exists():
        a.ham.mkdir(parents=True)
        for _, ad in SINIFLAR:
            (a.ham / ad).mkdir()
        print(f"Ham klasör oluşturuldu: {a.ham}\nFotoğrafları Saglam / Hasarli / Acik klasörlerine koyup tekrar çalıştırın.")
        return

    if a.cikti.exists():
        shutil.rmtree(a.cikti)
    rnd = random.Random(a.tohum)
    uyarilar, ozet, satirlar = [], {}, []

    for anahtar, ad in SINIFLAR:
        k = sinif_klasoru(a.ham, anahtar)
        if k is None:
            uyarilar.append(f"'{ad}' klasörü bulunamadı ({a.ham}).")
            ozet[ad] = (0, 0, 0, 0)
            continue
        paketler = paketlere_ayir(k, a.ara, a.boyut, uyarilar, a.blok)
        if not paketler:
            uyarilar.append(f"'{ad}' klasöründe fotoğraf yok.")
            ozet[ad] = (0, 0, 0, 0)
            continue

        sira = list(range(len(paketler)))
        rnd.shuffle(sira)
        n_test = max(1, round(len(paketler) * a.test_orani)) if len(paketler) >= 2 else 0
        test_idx = set(sira[:n_test])

        sayac = {"egitim": 0, "test": 0}
        for i, p in enumerate(paketler):
            bolum = "test" if i in test_idx else "egitim"
            hedef = a.cikti / bolum / ad
            hedef.mkdir(parents=True, exist_ok=True)
            for im, kaynak in p["goruntuler"]:
                sayac[bolum] += 1
                dosya = f"{anahtar}_{'t' if bolum == 'test' else ''}{sayac[bolum]:03d}.jpg"
                im.save(hedef / dosya, "JPEG", quality=90, optimize=True)
                satirlar.append([ad, bolum, p["ad"], dosya, kaynak.name])
        ozet[ad] = (sayac["egitim"], sayac["test"], len(paketler) - n_test, n_test)

        if sayac["egitim"] < MIN_EGITIM:
            uyarilar.append(f"{ad}: eğitimde {sayac['egitim']} fotoğraf var, en az {MIN_EGITIM} önerilir.")
        if sayac["test"] < MIN_TEST:
            uyarilar.append(f"{ad}: testte {sayac['test']} fotoğraf var, en az {MIN_TEST} önerilir.")
        if len(paketler) < 8 and not any("blok" in p["ad"] for p in paketler):
            uyarilar.append(f"{ad}: yalnızca {len(paketler)} paket algılandı. Çeşitlilik için 10+ farklı paket önerilir "
                            f"(paketler yanlış birleşiyorsa her paketi ayrı alt klasöre koyun).")

    a.cikti.mkdir(parents=True, exist_ok=True)
    with open(a.cikti / "paket_listesi.csv", "w", newline="", encoding="utf-8-sig") as f:
        w = csv.writer(f, delimiter=";")
        w.writerow(["Sinif", "Bolum", "Paket", "Dosya", "Orijinal dosya"])
        w.writerows(satirlar)

    sablon = Path(__file__).resolve().parent.parent / "docs" / "OneDrive_README.txt"
    if sablon.exists():
        metin = sablon.read_text(encoding="utf-8")
        for ad in ("Saglam", "Hasarli", "Acik"):
            e, t = ozet.get(ad, (0, 0, 0, 0))[:2]
            metin = metin.replace(f"{ad:<16}____      ____", f"{ad:<16}{e:<10}{t}")
        metin = metin.replace("FOTOĞRAF SAYILARI (doldurulacak)", "FOTOĞRAF SAYILARI")
        metin = metin.replace("Çekim tarihleri: __________", f"Düzenlenme tarihi: {dt.date.today():%d.%m.%Y}")
        (a.cikti / "README.txt").write_text(metin, encoding="utf-8")

    print("\nSINIF       EĞİTİM  TEST   (paket: eğitim/test)")
    for ad, (e, t, pe, pt) in ozet.items():
        print(f"{ad:<11} {e:>6} {t:>5}   ({pe}/{pt})")
    print(f"\nÇıktı: {a.cikti}")
    if uyarilar:
        print("\nUYARILAR:")
        for u in uyarilar:
            print(" -", u)


if __name__ == "__main__":
    main()
