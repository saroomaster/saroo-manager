# SAROO Manager

**[Open SAROO Manager](https://saroomaster.github.io/saroo-manager/)** · [English](#english) · [Português](#português)

## English

A browser-based manager for the **SAROO** (Sega Saturn) SD card. It reads every game the same way the official firmware ([tpunix/SAROO](https://github.com/tpunix/SAROO)) does, so you can manage covers, `saroocfg.txt` and saves without installing anything. The interface is available in English and Portuguese (PT/EN switch at the top).

No games or ROMs are included.

**How to use:** open the link above in **Chrome or Edge** on a computer, click **Open SD card** and pick the root of the card (the folder that contains `SAROO`). Firefox/Safari can use **Open read-only**: changed files are downloaded for you to copy to the card. A `.bak` copy is always made before overwriting a file.

**Features**
- **Games:** identifies each game by its IP.BIN and flags what won't boot (`.cue` without `BINARY`, missing `.cue`, `.chd` and other unsupported formats, loose files in `ISO`, folders hidden by categories, paths too long). Creates the `.cue` for single-`.bin` games.
- **Covers (`cover.bin`):** shows the cover each game gets, downloads missing covers from [libretro-thumbnails](https://github.com/libretro-thumbnails/Sega_-_Saturn) matched by **disc ID** (so fan translations and hacks work), accepts your own images (converted to 256 colors, 128×192 or 128×128), and writes a **full** or **slim** `cover.bin`.
- **Settings (`saroocfg.txt`):** menu language, A-Z order, disc swapping, categories, per-game `sector_delay`/`play_delay`/`pend_delay`/`exmem`/`multi_disc`, community recommendations from [williamdsw](https://github.com/williamdsw/saroo-configuration-list) and tpunix, and validation using the firmware parser's rules.
- **Saves:** maps `SS_SAVE.BIN` slots to the games on the card and makes a `.zip` backup.

**Firmware details it respects:** `cover_init()` only loads 64 KB of the `cover.bin` index, so the firmware only searches the **first 2048 covers** (covertool reserves 16384, and the official `cover.bin` already has ~2025). When saving, the manager puts the covers of the games on your card first. The first `saroocfg.txt` section must be `[global]`; only the first section matching a game counts; lines starting with a space are ignored.

---

## Português

Gerenciador do cartão SD do **SAROO** (Sega Saturn) que roda no navegador. Ele abre o cartão e lê cada jogo do mesmo jeito que o firmware oficial ([tpunix/SAROO](https://github.com/tpunix/SAROO)) lê. Com ele dá pra cuidar das capas, do `saroocfg.txt` e dos saves sem instalar nada.

Nenhum jogo ou ROM está incluído. Use apenas arquivos que você obteve legalmente.

## Como usar

1. Baixe o `index.html` e abra no **Chrome ou Edge** do computador. Pode ser direto do disco ou pelo GitHub Pages.
2. Clique em **Abrir cartão SD** e escolha a raiz do cartão, ou seja, a pasta que contém `SAROO`.
3. Autorize a edição quando o navegador pedir.

No Firefox e no Safari, que não abrem pastas para escrita, use **Abrir só para leitura**. Nesse modo os arquivos alterados são baixados para você copiar para o cartão.

Antes de gravar, o gerenciador sempre cria uma cópia `.bak` do arquivo anterior (`cover.bin.bak`, `saroocfg.txt.bak`).

## O que faz

**Jogos**
- Lê o IP.BIN de cada pasta em `SAROO/ISO` (ou nas categorias) e mostra ID, versão, região, data e título do disco.
- Avisa quando um jogo não vai carregar: `.cue` sem `BINARY`, arquivo citado no `.cue` que não existe, `.bin` sem `.cue`, formatos não suportados (`.chd`, `.ccd`, `.mds`…), arquivos soltos em `ISO`, caminho longo demais e pastas invisíveis por causa de categorias.
- Cria o `.cue` de jogos com um `.bin` só.

**Capas (`cover.bin`)**
- Mostra a capa que o SAROO vai exibir para cada jogo.
- Troca a capa por uma imagem sua (PNG, JPG, BMP…). A imagem é convertida para 256 cores em 128×192 ou 128×128.
- Busca capas na base [libretro-thumbnails](https://github.com/libretro-thumbnails/Sega_-_Saturn) e completa em lote as que faltam.
- Grava o `cover.bin` **completo** ou **enxuto** (só os jogos do cartão).

**Configuração (`saroocfg.txt`)**
- Idioma (inclusive português), ordem A-Z, troca de disco e categorias.
- Ajustes por jogo: `sector_delay`, `play_delay`, `pend_delay`, `exmem_1M/4M` e `multi_disc`.
- Compara os jogos do cartão com as listas de configuração do [williamdsw](https://github.com/williamdsw/saroo-configuration-list) e do tpunix e aplica as recomendações.
- Valida o arquivo com as regras do parser do firmware.

**Saves e backup**
- Lista os slots do `SS_SAVE.BIN` e mostra a qual jogo do cartão cada um pertence.
- Gera um `.zip` com `saroocfg.txt`, `SS_SAVE.BIN`, `SS_MEMS.BIN` (e `cover.bin`, se quiser).

## Detalhes do firmware que o gerenciador respeita

Conferido no código do firmware oficial (`Firm_MCU/Saturn/saturn_utils.c` e `cdimg.c`):

- **Limite de capas:** `cover_init()` só carrega 64 KB do índice do `cover.bin`, o que dá **2048 capas**. O covertool reserva 16384 entradas, mas o firmware não procura além da 2048ª. O `cover.bin` que vem no pacote oficial já tem 2025. Por isso, ao gravar, o gerenciador coloca os jogos do seu cartão no começo do índice.
- **Identificação da capa:** ID do jogo (até 11 caracteres, cortado antes do `V` da versão) + Adler-32 de 64 bytes do IP.BIN a partir de `0x30`.
- **`saroocfg.txt`:**
  - A primeira seção precisa ser `[global]`, senão o arquivo inteiro é ignorado.
  - Para cada jogo vale só a **primeira** seção que casar com o ID.
  - Linhas que começam com espaço são ignoradas.
  - Opções como `multi_disc` e `sector_delay` dentro do `[global]` valem para todos os jogos.
- **Jogos:** o firmware usa o primeiro `.cue` da pasta ou, se não houver `.cue`, o último `.iso`. O tipo do arquivo no `.cue` precisa ser exatamente `BINARY`. Com `category=` ativo, só aparecem jogos dentro das pastas de categoria.
- **Saves:** `SS_SAVE.BIN` tem um índice de 16 bytes por jogo e 64 KB por slot. O jogo é identificado pelos 8 primeiros caracteres do ID.

## Estrutura do projeto

```
index.html            página pronta (gerada pelo build)
src/core.js           formatos: IP.BIN, .cue, cover.bin, BMP, quantização, saroocfg.txt, saves, zip
src/app.js            interface
src/template.html     HTML/CSS
data/boxart_names.txt nomes das capas da libretro (para a busca funcionar sem API)
build.py              junta tudo em index.html
```

Para gerar de novo: `python build.py` (o resultado sai em `dist/index.html`; copie para a raiz).

O núcleo (`src/core.js`) roda no Node e foi testado contra o `covertool` oficial. O hash e o ID batem, e o `cover.bin` oficial, desmontado e remontado, sai byte a byte idêntico.

## Créditos

- SAROO: [tpunix](https://github.com/tpunix/SAROO)
- Formato do `cover.bin` e covertool: [Bucanero](https://github.com/bucanero)
- Configurações recomendadas: [williamdsw](https://github.com/williamdsw/saroo-configuration-list)
- Capas: [libretro-thumbnails](https://github.com/libretro-thumbnails/Sega_-_Saturn)

Licença GPLv3, a mesma do SAROO.
