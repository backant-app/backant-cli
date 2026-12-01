# Backant CLI

BE Studio projelerini yönetmek için komut satırı aracı.

## Gereksinimler

- Node.js (v20 veya üzeri)
- npm veya yarn

## NPM ile kurulum

Paket yayımlandığında CLI'ı global kur:

```bash
npm install -g backant-cli
```

## Kurulum

### 1. Projeyi Klonlayın

```bash
git clone <repository-url>
cd backant-cli
```

### 2. Bağımlılıkları Yükleyin

```bash
npm install
```

### 3. Projeyi Derleyin

```bash
npm run build
```

### 4. CLI'yi Global Olarak Kurun

```bash
npm link
```

Bu komut, `backant` komutunu sisteminizde global olarak kullanılabilir hale getirir.

**Alternatif:** Tek komutla kurulum:

```bash
npm run link
```

Bu komut hem build hem de link işlemini yapar.

## Kurulumu Doğrulama

Kurulumun başarılı olduğunu kontrol etmek için:

```bash
backant --version
```

Çıktı: `0.1.0` şeklinde bir versiyon numarası göstermelidir.

## Kullanım

### Yeni Proje Oluşturma

```bash
backant init <proje-adi>
```

Bu komut, belirtilen isimde yeni bir BE Studio projesi oluşturur ve temel yapıyı hazırlar.
`AGENTS.md` dosyasını ve `.agents/skills/bestudio/` ile `.claude/skills/bestudio/` altında agent yönergelerini de oluşturur. Var olan dosyaların üzerine yazmaz.

Agent'ın kullanacağı güncel Backant çalışma rehberini görmek için:

```bash
backant skill show
backant skill show --ref project-definitions
```

Projedeki CLI tarafından yönetilen agent yönergelerini güncellemek için:

```bash
backant skill sync
```

Kullanıcı tarafından düzenlenmiş yönergeler korunur ve `--force` verilmedikçe değiştirilmez.

### Proje Doğrulama

```bash
backant validate
```

Projenizin yapısını ve dosyalarını doğrular.

### Giriş Yapma

Cloud'a bağlanmak için:

```bash
backant login --staging
```

Günlük geliştirme hedefi **staging**'dir (`https://staging-api.backant.app`). Varsayılan (flagsiz) hedef Cloud / production'dır (`https://api.backant.app`). Cloud, staging ve lokal kimlik bilgileri ayrı saklanır.

Lokal backend'e bir kez giriş yap:

```bash
backant login --local
backant push --local
```

Cloud'a gitmek için varsayılan hedefi kullan; tekrar login gerekmez:

```bash
backant login
backant push --env dev
```

`--local` sunucu hedefini seçer. `--env` ise seçilen sunucudaki uygulama ortamını seçer.

### Snapshot Oluşturma

Projenizin snapshot'ını oluşturur:

```bash
backant snapshot
```

Özel bir çıktı dosyası belirtmek için:

```bash
backant snapshot --out snapshot.json
```

### Push (Yükleme)

Projenizi backend'e yükler:

```bash
backant push
```

Canonical format kontrolünü atlamak için:

```bash
backant push --force
```

### Pull (İndirme)

Backend'den projeyi indirir:

```bash
backant pull
```

Belirli bir domain'i indirmek için:

```bash
backant pull routes
backant pull actions
backant pull jobs
backant pull models
```

### Format

Proje dosyalarını canonical formata dönüştürür:

```bash
backant format
```

Belirli bir domain'i formatlamak için:

```bash
backant format routes
backant format actions
backant format jobs
backant format models
```

## Komutlar Özeti

| Komut | Açıklama |
|-------|----------|
| `backant init <name>` | Yeni proje oluştur |
| `backant validate` | Projeyi doğrula |
| `backant login [--local]` | Cloud'a veya `--local` ile lokal BE Studio'ya giriş yap |
| `backant snapshot [--out <file>]` | Snapshot oluştur |
| `backant push [options]` | Projeyi Cloud'a veya `--local` hedefe yükle |
| `backant pull [options] [domain]` | Backend'den projeyi indir |
| `backant format [domain]` | Dosyaları formatla |
| `backant inspect` | Canlı model yapılarını ve verileri incele |
| `backant data` | Canlı model kayıtlarını oku |
| `backant logs` | Action çalıştırma loglarını oku |
| `backant auth` | Uygulama authentication/access ayarlarını yönet |
| `backant secrets` | Şifreli server environment secret'larını yönet |
| `backant skill show [--ref <name>]` | Paket içindeki güncel agent yönergelerini yazdır |
| `backant skill sync [--force]` | Proje agent yönergelerini kur veya güncelle |

## CLI yayınlama (maintainer)

GitHub Actions, `package.json` sürümüyle eşleşen bir `v<version>` tag'i push edilince testleri ve paket kontrollerini çalıştırır, ardından NPM'e yayınlar. Depoda `NPM_TOKEN` adlı bir Actions secret tanımlı olmalıdır. Örneğin `package.json` sürümü `0.1.0` ise release tag'i `v0.1.0` olur.

## Proje Yapısı

BE Studio projesi şu yapıya sahiptir:

```
proje-adi/
├── bestudio.config.json    # Proje konfigürasyonu
├── routes/                  # Route tanımları
│   └── ...
├── jobs/                    # Job tanımları (opsiyonel)
│   └── ...
├── models/                  # Model tanımları (opsiyonel)
│   └── ...
├── services/               # Servis konfigürasyonları (opsiyonel)
│   └── ...
├── assets/                 # Asset konfigürasyonları (opsiyonel)
│   └── ...
└── .bestudio/              # CLI tarafından oluşturulan dosyalar
    ├── snapshot.json       # Proje snapshot'ı
    └── live-models.ts      # Canlı model tanımları
```

## Sorun Giderme

### `backant: command not found` hatası

CLI'nin düzgün kurulmadığını gösterir. Şu adımları deneyin:

1. `npm run link` komutunu tekrar çalıştırın
2. Terminal'i yeniden başlatın
3. `which backant` komutu ile kurulum yolunu kontrol edin

### Build hataları

TypeScript derleme hataları için:

```bash
npm run build
```

komutunu çalıştırıp hataları kontrol edin.

### Link hataları

Eğer `npm link` çalışmıyorsa, manuel olarak:

```bash
npm run build
sudo npm link
```

komutlarını deneyin (macOS/Linux için).

## Geliştirme

### Geliştirme Modu

CLI'yi geliştirme modunda çalıştırmak için:

```bash
npm run dev -- <komut>
```

Örnek:

```bash
npm run dev -- validate
```

### Test

Proje testleri için (eğer varsa):

```bash
npm test
```

## Lisans

Bu proje private bir projedir.

## Destek

Sorularınız için proje yöneticileriyle iletişime geçin.
