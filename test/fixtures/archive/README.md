# Золотые фикстуры архиватора `client.snapshots`

Каталог фиксирует байт-в-байт формат ustar-заголовка и порядок записей архива
папки снапшотов. Файлы `golden-gnu.tar` и `golden-bsdtar.tar` сгенерированы
внешними инструментами и **не редактируются руками**; входы лежат в `entries/`.
Главный эталон — `golden-gnu.tar`: тест `test/unit/snapshots-tar.test.ts`
сверяет с ним поток `tarChunks` побайтово.

## Входы (`entries/`)

- `1.shiki` — побайтовая копия `test/fixtures/snapshots/1.shiki`.
- `5114.shiki` — побайтовая копия `test/fixtures/snapshots/5114.shiki`.
- `manifest.json` — побайтовая копия `test/fixtures/snapshots/manifest.json`.

Порядок записей в обоих golden: `1.shiki`, `5114.shiki`, `manifest.json`
(в архиве упаковщика `manifest.json` идёт первым — golden сверяется с
`tarChunks` напрямую, без упаковщика папки).

## Генерация

Команды выполняются внутри `entries/`; байты результата Git хранит как binary
(`.gitattributes`: `*.tar binary`).

GNU tar из Git Bash (`"/c/Program Files/Git/usr/bin/tar.exe"`, версия 1.35):

```sh
tar --format=ustar -b 1 --owner=0 --group=0 --numeric-owner --mtime=@0 --mode=644 -cf ../golden-gnu.tar 1.shiki 5114.shiki manifest.json
```

Встроенный bsdtar Windows (`/c/Windows/System32/tar.exe`, версия 3.8.9):

```sh
tar --format ustar -b 1 --uid 0 --gid 0 --mtime @0 -cf ../golden-bsdtar.tar 1.shiki 5114.shiki manifest.json
```

## Контрольные суммы

- `golden-gnu.tar` — sha256
  `d1b8c0d72d768711a70a58bb53926fa91fbc4e0d180a71bb823e1c791cf54497`, 10240 байт.
- `golden-bsdtar.tar` — sha256
  `0e63a4f4b76f319d638ae90a26b38cdd6d1b21166cc915048c420295cf07c829`, 10240 байт.

## Отличия bsdtar (допустимые для парсера, недопустимые для писателя)

- `mode` берётся из ФС: в этой сборке `000666` (у писателя всегда `000644`);
- числовые поля терминируются пробелом, а не NUL (`0000000 \0` против
  `0000000\0`); парсер теста принимает оба терминатора;
- `devmajor`/`devminor` записываются восьмеричными нулями, у писателя — NUL.

Писатель библиотеки следует форме GNU tar: его заголовок побайтово равен
первому заголовку `golden-gnu.tar`.
