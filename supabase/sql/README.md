# Supabase güvenlik SQL'leri

Repoda migration altyapısı yok; bu dosyalar Supabase **SQL Editor**'den elle, sırayla çalıştırılır.
Her dosya tek transaction'dır: hata olursa hiçbir şey değişmez. Hepsi tekrar çalıştırılabilir.

| Dosya | Ne yapar | Geri alma |
|---|---|---|
| `00_on_kontrol.sql` | Sadece okur. Varsayımları doğrular. | — |
| `01_profiles_gizlilik.sql` | Telefon ve push token sızıntısını kapatır. `get_callable_phone`'a yetki kontrolü ve saatte 20 farklı kişi sınırı ekler. SECURITY DEFINER fonksiyonlarda `search_path`'i sabitler. anon'un gereksiz EXECUTE yetkilerini kaldırır (auth hook'ları hariç). İstemcinin çağırmadığı push/token fonksiyonlarını kapatır. | `01_geri_al.sql` |
| `02a_silme_hazirlik.sql` | Silme senkronu 1. aşama: REPLICA IDENTITY FULL'dan DEFAULT'a alınır, DM alıcı koruması eklenir, silinen mesaj arşivi ve temizleme tetikleyicileri kurulur, eski silinmiş mesajlar temizlenir. **Politikaya dokunmaz.** | `02_geri_al.sql` |
| `02b_silme_politika.sql` | Silme senkronu 2. aşama: SELECT politikalarından `NOT is_deleted` şartını kaldırır. Silme bundan sonra realtime ile diğer kullanıcılara ulaşır. 02a yoksa kendini durdurur. | `02_geri_al.sql` |
| `03_admin_logs_view.sql` | **İsteğe bağlı.** `admin_logs_view`'ı (auth.users e-postaları) admin dışına kapatır. | `03_geri_al.sql` |

## Uygulama sırası

0. **Önce admin panelini ve uygulamanın yeni sürümünü hazırlayın.** Bu daldaki istemci kodu SQL'den
   önce de sonra da çalışır. Admin paneli SQL'den hemen sonra yayınlanmalı, yoksa eski panelde
   telefonlar boş görünür (hata vermez). İstisna: 00'da `W phone index` satırında `unique=true`
   çıkarsa yeni mobil sürümü **01'den sonra** yayınlayın (01'den önce numara silen iki kullanıcı
   `profiles.phone`'a `''` yazar ve ikincisi UNIQUE hatası alır).
1. `00_on_kontrol.sql` çalıştırın. Sonuç tablosunda `beklenen` sütunuyla `deger` sütununu
   karşılaştırın. Dosyanın başındaki "NE ZAMAN DURMALI" listesinden biri varsa durun.
   Özellikle bakılacaklar: `P hook` (hook varsa auth_admin=true), `U push/token fonksiyon`
   (istemcinin çağırdığı ama listede olmayan fonksiyon), `P2 replica identity`.
2. `01_profiles_gizlilik.sql` çalıştırın. Çıktıdaki NOTICE'lar hangi fonksiyonların kapatıldığını söyler.
   **Test (eski ve yeni uygulama sürümüyle):**
   - Giriş yap, uygulama açılıyor mu, "profili tamamla" ekranına atmıyor mu?
     (Auth hook kullanılıyorsa: giriş bozulursa ilk şüpheli 01'dir, `01_geri_al.sql`.)
   - Profil düzenle: numara görünüyor mu (yeni sürüm), ad değiştirip kaydet, numara duruyor mu?
   - Numarası gizli olmayan birinin mesajında "ara" -> numara geliyor mu? Gizli olanda "gizlemiş" mesajı.
   - Engellediğin kişiyi aramayı dene -> numara gelmemeli.
   - **Telefon sınırı:** aynı kişiyi tekrar tekrar aramak serbest. Bir saatte 20 farklı kişiden sonra
     21. kişide "arama başarısız" uyarısı çıkmalı, uygulama çökmemeli. Admin ve kendi numaran sınırsız.
   - DM gönder -> karşı tarafa push bildirimi geliyor mu? Oda mesajı bildirimi geliyor mu?
   - Girişsiz: odalar ve sabit ilanlar açılıyor mu?
   - Admin paneli: Kullanıcılar (telefon + telefonla arama), Ödemeler, Sabit ilanlar, İtirazlar, Loglar.
   - SQL Editor'de doğrulama (authenticated rolüyle başkasının push token'ını okumak hata vermeli):
     `set role authenticated; select push_token from profiles limit 1; reset role;` -> "permission denied".
3. `02a_silme_hazirlik.sql` çalıştırın.
   **Test (iki telefon, aynı DM açık):**
   - B, A'nın mesajını okuyunca A'da "okundu" işareti çıkıyor mu? (okundu bilgisi bozulmamalı)
   - A ve B mesaj gönderip düzenleyebiliyor, kendi mesajını silebiliyor mu?
     (Bu aşamada silme diğer telefonda hâlâ ancak yenileyince görünür; normal.)
   - **Uzun mesaj testi:** 2-3 bin karakterlik bir DM gönderin, karşı taraf okusun.
     Mesaj metni karşı tarafta ve gönderende kaybolmamalı (realtime UPDATE'te uzun metin
     gelmeyebilir; uygulama boş metinle birleştirirse metin kaybolur. Görülürse bildirin).
4. **1-2 dakika bekleyin**, sonra `02b_silme_politika.sql` çalıştırın.
   **Test (iki telefon, aynı oda ve aynı DM açık):**
   - A odada mesaj siler -> B'nin ekranından sayfa yenilemeden kalkıyor mu?
   - Aynısı DM için. Sohbet listesinde son mesaj ve okunmamış sayısı doğru mu?
   - Silinen bir mesaja yanıt verilmiş mesajlar düzgün görünüyor mu?
   - Admin paneli -> Şikayetler: silinmiş şikayetli mesajın içeriği görünüyor mu (arşivden)?
   - Alıcı, karşı tarafın mesajını değiştiremez: SQL Editor'de
     `set role authenticated; set request.jwt.claims = '{"sub":"<B kullanıcı id>"}';`
     `update direct_messages set body = 'x' where id = '<A''nın mesaj id>'; reset role;`
     -> "DM_SADECE_OKUNDU" hatası vermeli. (Uygulama bunu zaten yapmıyor; bu sadece kötü niyetli istek kontrolü.)
5. 00'da `I2 admin_logs_view | is_admin filtresi var mı = false` çıktıysa `03_admin_logs_view.sql`.
   **Test:** Admin paneli -> Loglar açılıyor mu.

## Geri alma

Ters sırayla: `03_geri_al.sql` -> `02_geri_al.sql` -> `01_geri_al.sql`. Her biri kendi adımını,
uygulama sırasında alınan yedekten (`censal_yedek.kayit`) eski haline döndürür.
- `01_geri_al` telefonları `profiles.phone`'a geri yazar; **sızıntı geri gelir.** Telefon sorgu
  kaydı tablosu silinir, kapatılan fonksiyon yetkileri aynen geri gelir.
- `02_geri_al` hem 02a'yı hem 02b'yi geri alır (sadece 02a uygulanmışsa da çalışır): politikalar,
  REPLICA IDENTITY (önceki değeri, büyük ihtimalle FULL), temizleme tetikleyicileri ve DM alıcı
  koruması. Arşiv tablosunu silmez (silinen mesajların tek kopyası); dosyanın sonunda bilinçli
  çalıştırılacak `DROP TABLE` satırı var.
- Sadece 02b'yi geri almak için ayrı dosya yok: `02_geri_al` + `02a` yeniden çalıştırılabilir.
- `censal_yedek` şeması kalır; zararsızdır, isterseniz en sonda `DROP SCHEMA censal_yedek CASCADE;`.

## Bilinmesi gerekenler

- **Telefon artık `profile_private` tablosunda.** `profiles.phone` her zaman NULL. Okuma yolları:
  kendi numarası `get_my_profile_private()`, arama `get_callable_phone(uuid)`, admin `admin_profiles`.
  Uygulama `profiles.phone`'a yazmaya devam eder; tetikleyici numarayı alıp taşır.
  NULL yazmak "değişiklik yok", boş metin ('') yazmak "numarayı sil" demektir.
- **`profiles`'a ileride eklenen sütunlar istemciden okunamaz.** 01, tablo düzeyindeki SELECT
  yetkisini kaldırıp mevcut sütunlara tek tek yetki veriyor. Yeni bir sütun eklendiğinde,
  uygulama okuyacaksa açıkça yetki verin, yoksa o sütunu seçen sorgu "permission denied" alır:
  `grant select (yeni_sutun) on public.profiles to anon, authenticated;`
  Gizli kalması gereken bir sütunsa (token vb.) bu satırı çalıştırmayın.
- **01 kendini durdurursa:** push_token kullanan bir view (`public_profiles` dahil) ya da
  `profiles`'ı `SELECT *` / `%ROWTYPE` ile okuyan bir SECURITY INVOKER fonksiyon/tetikleyici
  bulunmuş demektir. Hata mesajı nesnenin adını verir; düzeltip 01'i tekrar çalıştırın
  (transaction geri alındığı için hiçbir şey değişmemiştir).
- **Silinmiş mesajları gören sunucu fonksiyonları:** `reserve_pin`, `mark_conversation_as_read`,
  silme fonksiyonları ve bildirim tetikleyicileri SECURITY DEFINER; RLS'i zaten atlıyorlardı,
  02b onlar için bir şey değiştirmez. (Örneğin `reserve_pin` silinmiş bir mesaja pin
  koymayı engellemiyorsa bu 02'den önce de mümkündü; 00 `X silinmis gorur` satırına bakın.)
  INVOKER fonksiyon ya da `security_invoker` view'lar 02b'den sonra silinmiş satırları da görür.
- **Telefon sorgu sınırı:** `get_callable_phone` her başarılı denemeyi `telefon_sorgu_kaydi`
  tablosuna yazar (istemci okuyamaz/yazamaz, 1 günden eski kayıtlar kendiliğinden silinir).
  Bir saatte 20 farklı kişiden sonra `TELEFON_SORGU_LIMITI` hatası döner. Sınır numaranın
  toplu toplanmasını yavaşlatır ama tamamen engellemez (çok hesap açan saldırgan). Daha sıkı
  seçenek (yapılmadı, öneri): numarayı sadece aralarında DM ya da aynı oda mesajı olan kişiye vermek.
- **Push token** sütunları sadece okumaya kapandı; yazma ve sunucu tarafı bildirim fonksiyonları
  (SECURITY DEFINER) etkilenmez. `profiles`'ı `select('*')` ile okuyan bir istemci kodu kalmamalı
  (şu an yok); varsa "permission denied" alır. İstemcinin çağırmadığı push gönderen fonksiyonlar
  (`send_expo_push` vb.) artık sadece service_role ve tetikleyiciler (sahip yetkisiyle) tarafından çağrılır.
- **DM alıcı koruması:** Alıcı, karşı tarafın mesajında doğrudan istekle sadece `read_at`'i
  değiştirebilir. Okundu bilgisi uygulamada `mark_conversation_as_read` RPC'siyle yazılıyor
  (SECURITY DEFINER, korumadan etkilenmez). Oda mesajlarında (`messages`) UPDATE politikası zaten
  sadece mesaj sahibine ve admin'e izin verdiği için ek koruma gerekmedi.
- **Silinen mesajlar** 02b'den sonra RLS'te görünür ama içerikleri boştur. Listeleri `is_deleted = false`
  filtresiyle çekmeyen her sorgu silinmiş satırları da alır. Realtime "old" kaydı REPLICA IDENTITY
  DEFAULT sayesinde sadece `id` taşır (FULL'da eski içeriği taşırdı).
- **Arşiv saklama süresi:** `silinen_mesaj_arsivi` DM içeriği de tutar. KVKK açısından bir saklama
  süresi belirleyin (ör. 90 gün) ve düzenli temizleyin:
  `delete from public.silinen_mesaj_arsivi where silindi_at < now() - interval '90 days';`
- Silinen mesajın Storage'daki fotoğraf/ses dosyası silinmez; sadece mesajdaki yolu temizlenir.
- **Önceden sızmış veri geri alınamaz.** Bu SQL'ler bugünden sonrasını kapatır; daha önce
  okunmuş telefon numaraları ve push token'lar başkalarının elinde olabilir. Push token'lar
  aşağıdaki Expo adımıyla değersizleşir; telefonlar için KVKK bildirim yükümlülüğünü
  (Kurul'a ve kişilere bildirim) bir hukukçuyla konuşun.

## Sabah yapılacaklar: Expo push güvenliği (bu gece YAPILMADI)

Sızan push token'larla herkes kullanıcılarınıza sahte bildirim gönderebilir. Expo'nun
"Enhanced Security for Push Notifications" özelliği, gönderimde erişim anahtarı (access token) ister;
anahtarı olmayan gönderimler reddedilir.

> ⚠️ **İkisi aynı anda yapılmalı.** Expo'da özelliği açıp sunucu fonksiyonlarına anahtarı eklemezseniz
> **tüm bildirimler durur.** Anahtarı ekleyip özelliği açmazsanız güvenlik kazanılmaz. Önce 2. adımı
> hazırlayın (henüz çalıştırmayın), sonra 1. ve 3. adımı arka arkaya yapın.

1. expo.dev -> proje -> **Credentials / Access tokens**: yeni bir access token oluşturun
   (robot kullanıcı önerilir). Değeri bir yere kopyalayın; tekrar gösterilmez.
2. Anahtarı veritabanında güvenli saklayın: Supabase -> **Vault**'a `expo_access_token` adıyla ekleyin
   (SQL'e ya da repoya düz metin olarak yazmayın).
   Push gönderen fonksiyonları bulun (00'daki `U push/token fonksiyon` satırları; büyük ihtimalle
   `send_expo_push` ve `send_push_notification`). Bunların `https://exp.host/--/api/v2/push/send`
   isteğine şu başlığı ekleyen `CREATE OR REPLACE` hazırlayın:
   `Authorization: Bearer <vault'tan okunan expo_access_token>`
   (`net.http_post(..., headers := jsonb_build_object('Content-Type','application/json',
   'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets
   where name = 'expo_access_token')))` gibi). Edge Function varsa ona da aynı başlık eklenir.
3. expo.dev -> proje -> **Project settings -> Push notifications**: "Enhanced Security for Push
   Notifications" seçeneğini açın ve **hemen ardından** 2. adımdaki SQL'i çalıştırın.
4. Test: DM ve oda mesajı gönderin, bildirim geliyor mu? Gelmiyorsa ilk iş Expo'daki seçeneği
   kapatın (bildirimler geri gelir), sonra başlığı kontrol edin.
5. Sızmış token'lar bu adımdan sonra anahtar olmadan işe yaramaz; token'ları sıfırlamaya gerek yok.

## Önerilen ama yapılmayan iyileştirmeler

- `get_callable_phone`: numarayı sadece aralarında DM ya da ortak oda mesajı olan kullanıcıya ver.
- Silmede `reply_to` alanını da temizlemek (silinen mesaja verilen yanıt ilişkisi görünür kalıyor).
- `is_blocked(a, b)`: sadece `auth.uid()` a ya da b ise cevap versin (başkalarının engel ilişkisi sorgulanamasın).
- Mesaj medyası Storage bucket'ını private yapıp imzalı URL kullanmak (00 `S storage`).
- Admin paneli telefonları `admin_profiles` view'ı yerine bir admin RPC'si ile okusun.
- `ban_appeals.user_phone`: telefonun kopyası; itiraz kapandıktan sonra temizlenmeli (00 `R sayim`).
