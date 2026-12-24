# PVCC — gerçek Fabric uygulama benchmark'ı

**Bu paket hazır bir performans sonucu içermez.** Önceki MacBook fonksiyonel koşusunun 11/11 testi, 179 benzersiz VALID transaction ID'si ve altı beklenen endorsement reddi doğrulandı. Bu paket aynı üç Fabric kanalında, önceki pvcc chaincode'una müdahale etmeden **pvccbench** adlı ikinci bir chaincode dağıtır.

## Kullanım — MacBook
Önceki pvcc_fabric_starter ağını açık bırakın. İndirdiğiniz ZIP'i ~/research/pvcc altında açın.

```bash
cd ~/research/pvcc/pvcc_fabric_benchmark
caffeinate -i bash scripts/run_benchmark.sh all
```

Caffeinate yalnızca komut çalışırken boşta sistem uykusunu önler; kapağı kapatmayın, bilgisayarı şarja bağlayın, Docker'ı kapatmayın. İlk önce chaincode her üç kanala dağıtılır. Dört yöntemin kapsama ilişkin fonksiyonel ön testi ve dört küçük pilot koşusu çalışır. Başarılı olursa 80 tam koşu otomatik başlar. Beklenen son durum FULL_BENCHMARK_OK ve BENCHMARK_STAGE_OK. İsterseniz yalnızca pilot için all yerine pilot, daha sonra full yazabilirsiniz. Aynı paketle tekrar full çalıştırmak tamamlanmış koşuları atlar; başarısız koşu ayrı dizine taşınır ve yeni izole namespace ile yeniden denenir. Mevcut Docker ağını ve runtime/private-attestors dizinini SILMEYİN. Bir runtime hatası görülürse önce sonucu/mesajı iletin. Gereksiz ağ temizliği yapmayın.

Süre tahmini (ölçülmüş değil): dağıtım ve pilot 10–20 dakika; 80 koşu 2–4 saat. Donanımda arka plan yoğunluğu ve contention süreyi uzatabilir. Ekranı kilitleyebilirsiniz fakat Mac'in uyumasına izin vermeyin.

```bash
bash scripts/collect.sh
```

Oluşan PVCC_Fabric_Benchmark_Results.zip dosyasını iletin. Sadece pilot yapılmışsa aynı toplama komutu pilot kanıtlarını içerir. Özel anahtarlar whitelist dışında tutulur; **runtime/private-attestors**, Fabric enrollment anahtarları veya tüm runtime dizinini paylaşmayın.

## 2×2 karşılaştırma
| Yöntem | Kilit kapsamı | Politika sürümü inceleme |
|---|---|---|
| global_full | Her iki kaynakta namespace seviyesinde münhasır gate + ortak per-key güvenlik yolu | 24 anahtar + bütün ilgili guard'lar |
| global_selective | Aynı iki gate ve aynı per-key güvenlik yolu | İlgili 2/4 anahtar; yalnızca drift olan guard'lar |
| scoped_full | İlgili per-key rezervasyonlar | 24 anahtar + bütün ilgili guard'lar |
| pvcc | İlgili per-key rezervasyonlar | İlgili 2/4 anahtar; yalnızca drift olan guard'lar |

Global kıyaslar ayrı iki yerel gate ile bütün kaynak güncellemelerini kilit altında bekletir; tam hazırlık/etki bölümü global seri hale gelir, fakat bırakma yerel terminal kayıtlarıyla yapılır. Bu gerçek dağıtımda tek atomik çapraz kanal mutex değildir. Her yöntemin rezervasyon, sertifika, CAS, terminal outcome, release, audit ve replay iş akışı aynıdır. Global yöntemler güçlü/optimal bir cross-chain rakibin doğrudan implementasyonu değildir; yorumlar bu kontrollü ablation ile sınırlanmalıdır. Global-epoch ve event-only fiziksel teste eklenmedi; makaledeki önceki sentetik negatif kontroller korunur.

## Önceden sabitlenmiş fiziksel iş yükü
- Her round: 24 politika (12+12), 12 hedef (6+6), hedef-başına sabit yetkilendirilmiş bağımlılık kuralı; her kaydın başlangıç sürümü 0, guard true.
- 16 istek/round, 5 seed (0–4), 4 yöntem, 4 senaryo: 80 koşu, 1.280 teklif edilen istek, 800 planlı politika güncellemesi. Seed-başına aynı trace ve başlangıç durumu; yöntemler deterministik rastgele sırada çalışır. Her round için benzersiz namespace.
- Stable: 0 güncelleme; 1,5 s teklif aralığı; 2 guard. Low churn: 8 güncelleme; 1,5 s; 2 guard. High churn: 16 güncelleme; 1,5 s; 2 guard. Hot contention: 16 güncelleme; 0,75 s; 4 guard; %65 tek hedef olasılığı. Bu son senaryo hem yük hem hotspot ve manifest büyüklüğünü değiştirir; tek faktör etkisi çıkarılmaz. Çalışma başına maksimum 4 proposal worker, bir update worker; planlı, gerçek başlama ve bitiş zamanları ayrı kayıtlı.
- Hedef kuralı, update dağılımları ve tekrar olasılığı seeded. Gerçek state geçişleri yöntemler arası farklı olabilir. Onay snapshot'ı kabul edilen worker başlarken alınır; queue time planlı varıştan ölçülür. Snapshot'ta false olan öneriler açıkça SNAPSHOT_DENIED; onaylı tekliflerin daha sonra LIVE_REJECT, TARGET_REJECT veya COMMIT sonucu oluşur.
- Bütün iş yüklerinde gerçek Fabric commit status beklenir. En fazla 12 açık MVCC_INVALID yeniden denemesi; belirsiz submit sonucu veya bekleme sınırı aşılırsa round durur. Geçersiz transaction benchmark hatası olarak gizlenmez. 4 dakikalık kaynak/gate bekleme sınırı. İlgisiz namespace kalıcıdır; başarısız round tekrar kullanılmaz.
- 25% olasılıkla planlanmış replay; onaydan önce reddedilen istek replay yapmaz. Terminal kayıt özgün txid ve CAS sürümüyle doğrulanır. Her başarılı effect öncesi ve sonrası hala tutulmakta olan guard'ların sürümü ve Boolean değeri okunarak audit yapılır. Round bittikten sonra tüm hedef sürümleri eşleşen tekil COMMIT sayısıyla, politika sürümleri update sayısıyla, toggle paritesi ve lock temizliğiyle karşılaştırılır. Audit başarısızsa süreç durur, başarılı gibi raporlanmaz.

## Ölçümler
Bu benchmark **Fabric Gateway** ile çalışan uygulama-düzeyi betiktir, Caliper raporu değildir. Nedeni, bir governance effect'inin birden fazla channel transaction'ı içeriyor olmasıdır; tek transaction TPS'yi benzersiz öneri goodput'u diye raporlamamak gerekir. Caliper istenirse ayrıca tek işlem/ağ seviyesinde kalibrasyon için eklenebilir.

- Goodput: benzersiz COMMIT / planlı ilk varıştan tüm teklif ve güncelleme kuyruğu drain edilene kadar geçen wall-clock saniye. Fiziksel transaction TPS ile aynı değildir. Setup ve son inventory audit zaman aralığı dışında. Proposal latency planlı varıştan closure+complete sonuna (kuyruk, kontrollü ready delay, gerekli before/after guard audit ve planlı replay dahil). Decision latency hedef VALID outcome'a kadar ayrı ölçülür. Ortalama/medyan/p95/p99 yalnız COMMIT için; tamamlanma oranları ayrı. P95/p99 küçük örneklemde betimleyicidir. Update wait planlı varıştan VALID policy update'e; hiç update olmayan round'da boş (sıfır değil).
- Transaction NDJSON: evaluate vs submit, VALID, invalid MVCC code, retry, block, txid, işlem türü ve gerçek ölçülen süre; kaynak poll miktarı; docker stats 15s örnekleme. Her karşılaştırmada aynı audit yükü uygulanır.
- Version checks *seal* içindeki gerçek gözlenen sürüm sayısı; anlamsal yeniden değerlendirme sayıları. Full scope'un ek MVCC read-set etkisi fiziksel ağın bir özelliğidir; simülasyondaki tick süresiyle eşitlenmez.
- analyze.py doğrulanmış her round için ham çıktıyı yeniden sayar, tüm sonuçları denetler ve seed-eşleştirilmiş farkları, n=5'e kadar betimleyici %95 t aralıklarını üretir. Başarılı commit olmayan round'larda koşullu latency yok; aralık yalnız tanımlı çiftlerle. Pilot sonuçları tam deneyden ayrı tutulur. 80 round bağımsız 80 seed değildir.
- Gerçek çalışma tek MacBook, 3 peer, 4 CA, 1 Raft orderer, 3 kanal, LevelDB, 1 s batch timeout; numaralı test kanalları korunur. Çok makineli performans, Byzantine fault tolerance veya threshold-signer güvenliği iddia edilmez. Üç Ed25519 laboratuvar attestor anahtarı tek güvenilir istemci sürecindedir; blockchain blok kriptografik ispatı değildir. Bu pakette gerçek ağ kesintisi/fault injection yoktur. Önceki 11 fonksiyonel test yeniden istemci bağlanmasını destekler, tam process/peer fault testi değildir.

## Ön testler
Yerel, atomik mock defterlerde dört kapsam kontrolü ve dört pilot iş yükü başarılı. Bunlar fiziksel sonuç değildir; paket içindeki mock log ayrı. Scope audit pilotun başında gerçek ağda tekrar edilir. Paket peer lifecycle CLI ile paketlenebilirliği ve npm lock dosyaları ile doğrulanmıştır, ancak MacBook'da çalıştırılmadan fiziksel benchmark sonucu yoktur.
