# Backant CLI

The official CLI for building, validating, deploying, and managing **Backant** SaaS backends — designed to work seamlessly with AI coding agents (Claude Code, Cursor, Antigravity, Codex).

## Requirements

- Node.js v20+

## Quick Install

```bash
npm install -g backant-cli
backant --version
```

## 5-Minute SaaS & AI Agent Quickstart

```bash
# 1. Sign in to Backant Cloud
backant login

# 2. Install the global Backant AI skill for Claude Code, Cursor, Antigravity & Codex
backant skill sync --global

# 3. Scaffold a SaaS starter backend (Task model + CRUD routes) and link to Cloud
backant init my-saas-backend --template saas --link
cd my-saas-backend

# 4. Watch files, auto-validate, and push to dev on save
backant dev

# 5. Deploy to production when ready
backant push --env prod
```

## Frontend SDKs

```bash
npm install @backant-app/auth-sdk @backant-app/live-sdk
```

```ts
import { createBackantAuth } from "@backant-app/auth-sdk";

export const auth = createBackantAuth({
  baseUrl: "https://api.backant.app",
  serverId: "<your-server-id>",
  env: "dev",
});
```

## Usage

### Create a Project

```bash
# Minimal starter
backant init my-backend

# SaaS starter (Task model + GET/POST /tasks routes) + link remote project immediately
backant init my-saas --template saas --link
```

`backant init` scaffolds `backant.config.json`, `routes/`, `models/`, `jobs/`, `services/`, `assets/`, `AGENTS.md`, and local agent skill entrypoints under `.agents/skills/backant/` and `.claude/skills/backant/` without overwriting existing files.

### Watch & Auto-Push (`backant dev`)

```bash
backant dev              # watches project files, validates, and pushes to --env dev
backant dev --staging    # watches and pushes against staging stack
```

Note: `backant dev` intentionally blocks `--env prod`; use `backant push --env prod` explicitly for production deployments.

### AI Coding Agent Skill

```bash
backant skill sync --global
backant skill show
backant skill show --ref project-definitions
```

---

## Local Contributor Setup (from source)

```bash
git clone <repository-url>
cd be-studio-cli
npm install
npm run build
npm link
```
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
| `backant init <name>` | Yeni proje oluştur (`schemaVersion: 2`) |
| `backant validate` | Projeyi, Contract v2 handler imzalarını ve kesin Flow DAG yapısını doğrula |
| `backant migrate [--dry-run]` | Eski (`schemaVersion: 1` / `(req, res)`) projeleri otomatik Contract v2'ye geçir | <!-- legacy-allow -->
| `backant login [--local]` | Cloud'a veya `--local` ile lokal Backant'a giriş yap |
| `backant snapshot [--out <file>]` | Snapshot oluştur |
| `backant push [options]` | Projeyi Cloud'a veya `--local` hedefe yükle |
| `backant pull [options] [domain]` | Backend'den projeyi indir |
| `backant format [domain]` | Dosyaları formatla |
| `backant inspect` | Canlı model yapılarını ve verileri incele |
| `backant data` | Canlı model kayıtlarını oku |
| `backant logs` | Action çalıştırma loglarını oku (`--errors`, `--status`, `--trace <traceId>`) |
| `backant auth` | Uygulama authentication/access ayarlarını yönet |
| `backant secrets` | Şifreli server environment secret'larını ve Account Vault bağlantılarını yönet (`ensure`, `link`, `list`, `set`, `unset`) |
| `backant skill show [--ref <name>]` | Paket içindeki güncel agent yönergelerini yazdır |
| `backant skill sync [--force]` | Proje agent yönergelerini kur veya güncelle |
| `backant upgrade [--check]` | CLI'yi NPM üzerinden son sürüme güncelle (varsa kırılma notlarını gösterir ve global agent skill'lerini senkronlar) |

### Secret Yönetimi ve Account Vault

API key ve gizli bilgileri terminal geçmişine veya `.env` dosyalarına yazmadan güvenle bağlamak için:

- `backant secrets ensure <KEY> --env <dev|staging|prod> [--no-wait]`: Secret tanımlı değilse `app.backant.app/connect/secret` linki üretir ve tarayıcıdan onaylanana kadar bekler.
- `backant secrets link <KEY> [--alias <label>] --env <env>`: Hesabındaki Account Vault'ta kayıtlı bir secret'ı (opsiyonel etiketle) seçili ortama bağlar.
- `backant secrets list --env <env>`: Ortamdaki secret'ları ve kaynaklarını (`env` veya `vault:<alias>`) listeler.
- `backant secrets set <KEY> --from-env <VAR> --env <env>`: CI/otomasyonlar için yerel ortam değişkeninden secret yükler.
- `backant secrets unset <KEY> --env <env>`: Secret veya Account Vault bağlantısını ortamdan kaldırır.

### Log İnceleme ve Trace Korelasyonu

- `backant logs list --since 24h --errors`: Yakalanmamış hataları ve `5xx` yanıtlarını listeler.
- `backant logs list --trace <traceId>`: İstemciye dönen `traceId` (`tr_...`) ile ilgili execution logunu doğrudan bulur.
- `backant logs get <executionId>`: `httpCalls` (varsa ağ hatası `errorCode` / `errorCause` dahil), `dbOperations` ve maskelenmiş `consoleLogs` detayını gösterir.

## CLI yayınlama (maintainer)

GitHub Actions, `package.json` sürümüyle eşleşen bir `v<version>` tag'i push edilince testleri ve paket kontrollerini çalıştırır, ardından NPM'e yayınlar. Depoda `NPM_TOKEN` adlı bir Actions secret tanımlı olmalıdır. Örneğin `package.json` sürümü `0.1.0` ise release tag'i `v0.1.0` olur.

## Proje Yapısı

Backant projesi şu yapıya sahiptir:

```
proje-adi/
├── backant.config.json     # Proje konfigürasyonu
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
