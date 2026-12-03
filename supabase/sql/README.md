# Supabase güvenlik SQL'leri

Repoda migration altyapısı yok; bu dosyalar Supabase **SQL Editor**'den elle, sırayla çalıştırılır.
Her dosya tek transaction'dır: hata olursa hiçbir şey değişmez. Hepsi tekrar çalıştırılabilir.

| Dosya | Ne yapar | Geri alma |
|---|---|---|
| `00_on_kontrol.sql` | Sadece okur. Varsayımları doğrular. | — |
| `01_profiles_gizlilik.sql` | Telefon ve push token sızıntısını kapatır, `get_callable_phone`'a yetki kontrolü ekler, SECURITY DEFINER fonksiyonlarda `search_path` sabitler, anon'un gereksiz EXECUTE yetkilerini kaldırır. | `01_geri_al.sql` |
| `02_silme_senkronu.sql` | Silinen oda/DM mesajlarını realtime ile diğer kullanıcılara iletir; içeriği temizler, orijinali admin arşivine koyar. | `02_geri_al.sql` |
| `03_admin_logs_view.sql` | **İsteğe bağlı.** `admin_logs_view`'ı (auth.users e-postaları) admin dışına kapatır. | `03_geri_al.sql` |

## Uygulama sırası

0. **Önce admin panelini ve uygulamanın yeni sürümünü hazırlayın.** Bu daldaki istemci kodu SQL'den
   önce de sonra da çalışır. Admin paneli SQL'den hemen sonra yayınlanmalı, yoksa eski panelde
   telefonlar boş görünür (hata vermez).
1. `00_on_kontrol.sql` çalıştırın. Sonuç tablosunda `beklenen` sütunuyla `deger` sütununu
   karşılaştırın. Dosyanın başındaki "NE ZAMAN DURMALI" listesinden biri varsa durun.
2. `01_profiles_gizlilik.sql` çalıştırın.
   **Test (eski ve yeni uygulama sürümüyle):**
   - Giriş yap, uygulama açılıyor mu, "profili tamamla" ekranına atmıyor mu?
   - Profil düzenle: numara görünüyor mu (yeni sürüm), ad değiştirip kaydet, numara duruyor mu?
   - Numarası gizli olmayan birinin mesajında "ara" -> numara geliyor mu? Gizli olanda "gizlemiş" mesajı.
   - Engellediğin kişiyi aramayı dene -> numara gelmemeli.
   - DM gönder -> karşı tarafa push bildirimi geliyor mu?
   - Girişsiz: odalar ve sabit ilanlar açılıyor mu?
   - Admin paneli: Kullanıcılar (telefon + telefonla arama), Ödemeler, Sabit ilanlar, İtirazlar, Loglar.
   - SQL Editor'de doğrulama (authenticated rolüyle başkasının push token'ını okumak hata vermeli):
     `set role authenticated; select push_token from profiles limit 1; reset role;` -> "permission denied".
3. `02_silme_senkronu.sql` çalıştırın.
   **Test (iki telefon, aynı oda ve aynı DM açık):**
   - A odada mesaj siler -> B'nin ekranından sayfa yenilemeden kalkıyor mu?
   - Aynısı DM için. Sohbet listesinde son mesaj ve okunmamış sayısı doğru mu?
   - Silinen bir mesaja yanıt verilmiş mesajlar düzgün görünüyor mu?
   - Admin paneli -> Şikayetler: silinmiş şikayetli mesajın içeriği görünüyor mu (arşivden)?
4. 00'da `I2 admin_logs_view | is_admin filtresi var mı = false` çıktıysa `03_admin_logs_view.sql`.
   **Test:** Admin paneli -> Loglar açılıyor mu.

## Geri alma

Ters sırayla: `03_geri_al.sql` -> `02_geri_al.sql` -> `01_geri_al.sql`. Her biri kendi adımını,
uygulama sırasında alınan yedekten (`censal_yedek.kayit`) eski haline döndürür.
- `01_geri_al` telefonları `profiles.phone`'a geri yazar; **sızıntı geri gelir.**
- `02_geri_al` arşiv tablosunu silmez (silinen mesajların tek kopyası); dosyanın sonunda
  bilinçli çalıştırılacak `DROP TABLE` satırı var.
- `censal_yedek` şeması kalır; zararsızdır, isterseniz en sonda `DROP SCHEMA censal_yedek CASCADE;`.

## Bilinmesi gerekenler

- **Telefon artık `profile_private` tablosunda.** `profiles.phone` her zaman NULL. Okuma yolları:
  kendi numarası `get_my_profile_private()`, arama `get_callable_phone(uuid)`, admin `admin_profiles`.
  Uygulama `profiles.phone`'a yazmaya devam eder; tetikleyici numarayı alıp taşır.
  NULL yazmak "değişiklik yok", boş metin ('') yazmak "numarayı sil" demektir.
- **Push token** sütunları sadece okumaya kapandı; yazma ve sunucu tarafı bildirim fonksiyonları
  (SECURITY DEFINER) etkilenmez. `profiles`'ı `select('*')` ile okuyan bir istemci kodu kalmamalı
  (şu an yok); varsa "permission denied" alır.
- **Silinen mesajlar** artık RLS'te görünür ama içerikleri boştur. Listeleri `is_deleted = false`
  filtresiyle çekmeyen her sorgu silinmiş satırları da alır.
- **Arşiv saklama süresi:** `silinen_mesaj_arsivi` DM içeriği de tutar. KVKK açısından bir saklama
  süresi belirleyin (ör. 90 gün) ve düzenli temizleyin:
  `delete from public.silinen_mesaj_arsivi where silindi_at < now() - interval '90 days';`
- Silinen mesajın Storage'daki fotoğraf/ses dosyası silinmez; sadece mesajdaki yolu temizlenir.
