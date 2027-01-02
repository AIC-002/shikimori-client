# Золотые фикстуры `client.snapshots`

Файлы фиксируют байт-в-байт формат сериализации снапшотов (`1.shiki`, `5114.shiki`),
манифеста (`manifest.json`) и файла франшизы (`franchise-frieren.shiki`) и проверяются
тестом `test/unit/snapshots-format.test.ts`.
Все файлы получены интерпретатором Python (независимая от библиотеки реализация
формата) и не редактируются вручную. Входные объекты лежат рядом: `1.input.json`
(полный конверт снапшота), `5114.input.json` (объект `data` конверта),
`manifest.input.json` и `franchise-frieren.input.json` (полный конверт франшизы).

Команды выполняются из корня репозитория; запись байтовая (UTF-8, LF, без BOM) —
текстовый `open` на Windows дал бы CRLF.

## 1.shiki

Вход — `1.input.json`, полный конверт снапшота. Команда:

```sh
python -I -c "import json, hashlib; envelope = json.load(open('test/fixtures/snapshots/1.input.json', encoding='utf-8')); body = json.dumps(envelope, sort_keys=True, indent=2, ensure_ascii=False) + '\n'; payload = body.encode('utf-8'); open('test/fixtures/snapshots/1.shiki', 'wb').write(payload); print(hashlib.sha256(payload).hexdigest()); print(len(payload))"
```

- sha256: `696384aa9928ff671ab5f2199eae5976ea5d87b4f668cb732e182fb65a777c3c`
- размер: 1812 байт

## 5114.shiki

Вход — `5114.input.json`; конверт собирает скрипт. Команда:

```sh
python -I -c "import json, hashlib; data = json.load(open('test/fixtures/snapshots/5114.input.json', encoding='utf-8')); envelope = {'format': 'shikimori-anime-snapshot', 'formatVersion': 1, 'id': 5114, 'projection': 'details', 'fetchedAt': '2027-01-01T12:00:00.000Z', 'data': data}; body = json.dumps(envelope, sort_keys=True, indent=2, ensure_ascii=False) + '\n'; payload = body.encode('utf-8'); open('test/fixtures/snapshots/5114.shiki', 'wb').write(payload); print(hashlib.sha256(payload).hexdigest()); print(len(payload))"
```

- sha256: `cba6b30d1060b2708cf61ca4143085cc82b69896c2dde3b71ee030224b97b304`
- размер: 4285 байт

## manifest.json

Вход — `manifest.input.json`; порядок записей во входе намеренно обратный — записи
манифеста сортируются по возрастанию id. Команда:

```sh
python -I -c "import json, hashlib; src = json.load(open('test/fixtures/snapshots/manifest.input.json', encoding='utf-8')); manifest = {'format': 'shikimori-anime-snapshot-manifest', 'formatVersion': 1, 'generatedAt': src['generatedAt'], 'generator': src['generator'], 'projection': src['projection'], 'count': len(src['entries']), 'entries': sorted(src['entries'], key=lambda entry: entry['id'])}; body = json.dumps(manifest, sort_keys=True, indent=2, ensure_ascii=False) + '\n'; payload = body.encode('utf-8'); open('test/fixtures/snapshots/manifest.json', 'wb').write(payload); print(hashlib.sha256(payload).hexdigest()); print(len(payload))"
```

- sha256: `c2cce25c5f26c949a4ac815f0f61cd42dbfa73a7a26c9c29ddf7573f025d5c95`
- размер: 634 байт

## franchise-frieren.shiki

Вход — `franchise-frieren.input.json`, полный конверт файла франшизы (порядок
ключей во входе намеренно перепутан — сериализация сортирует ключи). Команда:

```sh
python -I -c "import json, hashlib; envelope = json.load(open('test/fixtures/snapshots/franchise-frieren.input.json', encoding='utf-8')); body = json.dumps(envelope, sort_keys=True, indent=2, ensure_ascii=False) + '\n'; payload = body.encode('utf-8'); open('test/fixtures/snapshots/franchise-frieren.shiki', 'wb').write(payload); print(hashlib.sha256(payload).hexdigest()); print(len(payload))"
```

- sha256: `7804e09179e3c27e608eb7b825a6520180d022b6a8185b8752314bc501ab291e`
- размер: 1437 байт

## Замечания

- sha256 и bytes обеих записей манифеста — checksum и размер реальных файлов
  `1.shiki` и `5114.shiki` из этого каталога; `fetchedAt` записи равен полю
  `fetchedAt` конверта соответствующего снапшота.
- Конец строки — LF; `.gitattributes` (`* text=auto eol=lf`) сохраняет LF при коммите
  и выгрузке, поэтому байтовое сравнение в тесте стабильно.
- Байтовое совпадение с Python верно не для всех чисел: JS печатает `1e-7` там, где
  Python — `1e-07`, опускает нулевую дробную часть (`5` вместо `5.0`) и теряет точность
  на целых за пределами безопасного целого. Поэтому во входных JSON не использовать
  экспоненциальную запись, floats с нулевой дробной частью и целые вне безопасного
  диапазона. Если golden-тест падает на числе, это не повод «подгонять» фикстуру под
  вывод Python: формат определяется сериализатором, фикстура должна оставаться
  в воспроизводимом диапазоне.
