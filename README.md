# İkili Oyunlar 🎮

Farklı bilgisayarlardan iki kişinin aynı odada, tarayıcıdan birlikte oynadığı oyunlar.
Sunucu yok: oyuncular **WebRTC (PeerJS)** ile doğrudan birbirine bağlanır, site statik olarak (ör. GitHub Pages) yayınlanabilir.

## Oyunlar

| Oyun | Klasör | Açıklama |
|---|---|---|
| 🧩 Ortak Yapboz | `games/puzzle/` | Aynı yapbozu birlikte çözün; taşınan parçalar, imleçler ve yerleşen parçalar iki ekranda da canlı görünür. |

## Nasıl oynanır

1. Oyunu aç → oda otomatik oluşur, adres çubuğuna `?oda=xxxxxx` eklenir.
2. **Davet linkini kopyala** → arkadaşına gönder.
3. Arkadaşın linki açınca aynı odaya bağlanırsınız.

- Odayı açan **ev sahibi**dir; oyunun durumu onun tarayıcısında saklanır. Sayfayı yenilese bile yapboz kaldığı yerden devam eder, arkadaşı otomatik yeniden bağlanır.
- Bir parçayı biri tutarken diğeri tutamaz (tutan kişinin renginde çerçeve görünür).
- Parçalar doğru yerine ya da doğru komşusuna yaklaşınca yerine oturur.

## Yerelde çalıştırma

ES modülleri kullanıldığı için dosyayı doğrudan açmak yerine basit bir sunucu gerekir:

```bash
python3 -m http.server 8000
# http://localhost:8000
```

Aynı bilgisayarda test için linki **başka bir tarayıcıda veya gizli pencerede** aç (aynı sekmede yenilemek ev sahibi olarak kalır).

## Yapı

```
index.html            # oyun listesi
shared/room.js        # iki kişilik oda bağlantısı (PeerJS), yeniden bağlanma, kalp atışı
shared/style.css      # ortak tema
games/puzzle/         # Ortak Yapboz
```

### Yeni oyun eklemek

`shared/room.js` içindeki `Room` sınıfını kullan:

```js
import { Room } from '../../shared/room.js';
const room = new Room('oyun-adi', {
  onStatus: (s) => {},            // connecting | waiting | connected | host-missing | error
  onPeerJoin: () => {},
  onPeerLeave: () => {},
  onMessage: (msg) => {},
});
room.start();
room.send({ t: 'hamle', ... });
room.isHost; room.inviteLink;
```

Sonra `index.html`'deki listeye bir kart ekle.

## Notlar

- Bağlantı kurulumu için PeerJS'in ücretsiz bulut sinyal sunucusu ve Google STUN sunucuları kullanılır. Çok kısıtlı kurumsal ağlarda (simetrik NAT) doğrudan bağlantı kurulamayabilir; o durumda bir TURN sunucusu eklemek gerekir (`shared/room.js` → `iceServers`).
- Yapboz resimleri [picsum.photos](https://picsum.photos)'tan gelir; yüklenemezse rastgele renkli bir desen üretilir.
