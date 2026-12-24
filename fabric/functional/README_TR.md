# PVCC Fabric fiziksel doğrulama — MacBook, aşama 1

Bu paket yeni makalenin PVCC protokolünün **deneysel Fabric chaincode uygulamasıdır**, öğrencinin kayıp GitHub projesinin kurtarılmış sürümü değildir. Gerçek ağdaki fonksiyonel testlerin çalıştırılması kullanıcı makinesinde yapılmalıdır. Paketi hazırlayan ortamda Docker yoktu: gerçek peer/orderer üzerinde ağ testi bu aşamada henüz yapılmadı. Bununla birlikte aynı sürümdeki gerçek Fabric CLI araçlarıyla sintetik MSP kullanarak üç kanalın genesis blokları üretildi ve üyelikleri çözümlenerek doğrulandı; Node mantıksal testlerinde 11/11 başarı elde edildi. Bu ikisi fiziksel deney sonucu değildir.

## Ön koşullar (mevcut)
- macOS ARM64, Node 24, Docker Desktop, jq ve python3 (Conda ortamı değiştirilmez).
- ~/research/pvcc/fabric-samples, Fabric 2.5.17, CA 1.5.17; sabit örnek commit c691cf94a99372e0225927d7927b1bc367018029.
- Test-network çalışıyor, Org1, Org2, Org3 ve orderer ayakta. Org3 pvccsmoke kanalına eklenmiş olmalı.
- Test ağını kapatmayın, network.sh down komutunu çalıştırmayın. Paket mevcut kimlikleri yeniden kullanır. Öğrencinin dosyalarına dokunmaz.

## Çalıştırma
ZIP'in içindeki pvcc_fabric_starter dizinini ~/research/pvcc altına açın.

```bash
cd ~/research/pvcc/pvcc_fabric_starter
bash scripts/run_all.sh
```

Betiğin üç aşaması vardır: 01_channels.sh, 02_deploy.sh, 03_functional.sh. İlk hata olursa durur. Başarılıysa son satırlarda CHANNEL_SETUP_OK, CHAINCODE_DEPLOY_OK, FUNCTIONAL_TESTS_OK 11/11, FUNCTIONAL_STAGE_OK ve ALL_FUNCTIONAL_STAGES_OK görülür. Bir hata halinde tam hata metnini gönderin; mevcut ağı silmeyin, private-attestors dizinini silmeyin. Sözleşme kaynaklarını değiştirmeden, aşamaları ayrı ayrı tekrar çalıştırmak mümkün: örneğin bash scripts/02_deploy.sh. Testler her koşuda farklı sentetik kayıt kimlikleri kullanır.

```bash
bash scripts/collect.sh
```

Oluşan PVCC_Fabric_Functional_Results.zip dosyasını paylaşın. Toplayıcı yalnızca izin verilen log ve sonuç dosyalarını ekler; özel anahtar / enrollment kimliği / tüm runtime dizinini zip'lemez. **runtime/private-attestors dizinini ve Fabric organizasyonlarının özel anahtarlarını göndermeyin.** Betik çıktı dosyasını tekrar çalıştırırken yeniler. Günlüklerde yerel dosya yolları olabilir.

## Gerçek ağ topolojisi

| Kanal | MSP üyeleri | Chaincode endorsement |
|---|---|---|
| pvccmembership | Org1MSP, Org3MSP | AND(Org1.peer, Org3.peer) |
| pvccconstitution | Org2MSP, Org3MSP | AND(Org2.peer, Org3.peer) |
| pvccvoting | Org1MSP, Org2MSP, Org3MSP | AND(Org1.peer, Org2.peer, Org3.peer) |

Her organizasyonun bir peer'i, dört CA (orderer ve üç organizasyon) ve tek Raft orderer. Tek fiziksel Mac üzerinde Docker ile çalışır; fiziksel host çeşitliliği, yüksek erişilebilirlik veya Byzantine toleransı sağladığı ileri sürülemez. Mevcut LevelDB altyapısı korunur; ayrı CouchDB katmanı eklenmez. BatchTimeout 1 saniye, MaxMessageCount 100, PreferredMaxBytes 2 MB, AbsoluteMaxBytes 10 MB. Önceki simülasyon ile bu ayarlar aynı birimleri temsil etmez.

## Protokol ve sınırlar
- Vote approval, kural manifesti, kalıcı per-key paylaşımlı okuma ve münhasır yazma rezervasyonları; sürüm kontrolü, açık seal, hedef CAS ve terminal sonuç aynı yerel işlemde; sonuç kanıtıyla release ve attempt kapanış bariyeri. Rule kayıtları deneyde sabittir, onaylar sentetik otorize girdidir; tam bir seçim veya dernek yönetim sistemi değildir.
- Kanal başına ayrı Ed25519 makbuz anahtarı yaratılır. Akıllı sözleşme kamu anahtarıyla imzayı, domain, attempt, canonical SHA-256 digest ve içerik bağlarını denetler. Gateway istemcisi geçerli commit durumunu bekler, sonra kayıtları peer'den okur ve makbuz imzalar. Snapshot'lar güvenilir committed-state sorgularıdır. Bu tek güvenilir laboratuvar attestor sürecidir; üç bağımsız veya threshold imzalayıcı, doğrudan blok ispatı veya saldırgan attestor modeli değildir.
- Sözleşme bootstrap'ı güvenilen ilgili organizasyondan yapılır ve operator identity MSP+ID ile sabitlenir. Tüm yeni mutation işlemleri bu kimlikle sınırlandırılır. Mekanizmanın uygulama düzeyi güven varsayımları açıkça korunur.
- Disconnect/reconnect testleri yeni Gateway istemcisiyle kalıcı kayıtları yeniden okuyarak çalışır; fiziksel node arızası veya gerçek process kill testi değildir.
- Sonuçta transaction bazında VALID durumu, blok numarası ve süre kaydedilir. Endorsement reddinin nedeninin beklenen güvenlik koşulu olması şarttır; bağlantı hatası negatif test başarısı sayılmaz.
- Bu aşamada yalnızca PVCC vardır; Caliper ve gerçek kontrollü global/scoped ablation karşılaştırmaları henüz yapılmamıştır. Fonksiyonel süreler benchmark sonucu olarak kullanılmamalıdır. Başarıdan sonra aynı sabit ağ ayarlarıyla karşılaştırmalı workload/benchmark aşaması hazırlanacaktır.

## Önceden yapılan doğrulama
tests/mock_test.js / mock_results.log: aynı chaincode çekirdeğinde 11 mantıksal test (in-memory taklit, Fabric MVCC/net performansı değil). Paket npm bağımlılıkları için lock dosyaları içerir. Gerçek genesis blokları özel sentetik test anahtarlarıyla hazırlanmış ve sadece üyelik listeleri kontrol edilmiştir.
