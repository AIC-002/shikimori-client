/* eslint-disable n/no-unsupported-features/node-builtins -- тестовая инфраструктура C31: register доступен с 20.6, помечен экспериментальным в @types/node. */
// Прелоад для C31: блокирует резолв peer-пакета graphql в дочернем процессе,
// моделируя его отсутствие, не трогая дерево зависимостей основного прогона.
import { register } from 'node:module';

register('./no-graphql-hook.mjs', import.meta.url);
