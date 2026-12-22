# UX-аудит UI Daedalyze

2026-12-20. Объект: `packages/ui` (экраны Overview, Graph, Context, Sessions), демо-сборка на записанных
ответах `test/data/basic.json` (fixtures/basic: claude-code + codex, 3 сессии).

## Метод

- Прочитаны `docs/SPEC.md` (разделы «Оболочки IDE и UI», «Требования к UI», «Анализ, визуализация и
  дрейф», «Контекст и бюджеты»), `packages/server/src/protocol.ts` и код всех экранов.
- Снимки (`scripts/shot.ts`, порт 4761): overview (светлая и тёмная), graph, graph с выбранным узлом
  (`code-reviewer`, `PreToolUse:^Bash$:0.0`), context, sessions, сессия S1 claude-code (1400×900 и
  1400×1700), те же экраны на ширине 760 px.
- Пройдены пять сценариев разработчика, который поддерживает харнесс Claude Code / Codex. Оценка по
  эвристикам Нильсена, иерархии информации, плотности, формулировкам, навигации, обратной связи,
  клавиатуре и ширине 700 px.
- Состояние «нет сессий» в демо недоступно: оценено по коду (`Coverage.tsx`, `SessionList.tsx`,
  `Graph.tsx` `UsageNotice`, `App.tsx` `Header`).

## Главное в пяти пунктах

1. **Overview начинается с наименее полезного.** Первой идёт карточка контекста, где все четыре
   строки говорят `no threshold` и `+1 of unknown size`. Находки идут второй карточкой, а ответ на
   вопрос «что не используется» (`Never used 1`) — число без ссылки.
2. **Переходы между экранами работают только в одну сторону.** Из находки можно попасть в граф или
   сессию, но вернуться нельзя: нет «Назад», нет истории, нет состояния в URL. Из графа и контекста
   нельзя попасть к находкам о компоненте.
3. **Обещание «каждая находка ведёт к файлу» в браузере не выполняется.** Без `transport.open`
   `SourceLink` превращается в серый текст: в `daedalyze ui` ни один файл не открывается и путь нельзя
   скопировать одним действием.
4. **На экране сессии проблемы приходится искать глазами.** 2 ошибки API, отказ MCP-вызова,
   блокировка хуком, компакция и 2 компонента вне конфига видны только как цветные строки среди 41
   события. На каждое действие тула приходится 2–3 строки таймлайна.
5. **Контекст отвечает не на тот вопрос.** На «почему контекст такой большой» экран показывает ≈195
   токенов и не говорит, что системный промпт вендора и схемы встроенных тулов в эту сумму не входят.
   При этом первый вызов модели в S1 видит ~910 токенов, а до компакции было 160 000.

## Что уже сделано хорошо (сохранить)

- Почти у каждого числа есть пометка происхождения (`from logs`, `from config`, `estimate`), у
  оценки стоит `≈`.
- Пустые состояния предлагают действие: `Import logs`, `Reload`, `Clear filters`, сниппет
  `budgets` с путём к конфигу.
- Клавиатура проработана глубоко: роуминговый tab stop в таблице графа и в списке сессий, стрелки
  в списке агентов, Esc закрывает детали и возвращает фокус, после «Назад» фокус встаёт на открытую
  строку.
- Длинные списки виртуализированы (находки от 50, таблица графа от 150, сессии, таймлайн с
  постраничной подгрузкой).
- Есть табличное представление графа, у графика роста контекста есть `Table`.
- Тема берёт цвета из `--vscode-*`, светлая и тёмная работают.
- Тексты о приватности на месте: «Prompts and tool results are not stored», «Logs stay on this
  machine».

## Сценарии

### 1. «Что в моём харнессе лишнее или сломано?» (Overview → файл)

| Шаг                                        | Что видит пользователь                                                                                       | Проблема                                                                                                                             |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| Открывает Overview                         | Сверху `Context at session start`: 4 агента по ~200 токенов, у всех `no threshold`                           | Нет сигнала «всё ли в порядке». Главная карточка ничего не просит сделать                                                            |
| Ищет проблемы                              | `Findings`, 6 warn из 10. Первые четыре одного кода `trace/unknown-component`, рекомендация повторена 4 раза | Нет группировки, две строки `skill deploy-prod was used in 1 session(s)…` неотличимы (вендор виден только в ссылке сессии)           |
| Хочет только warn                          | Счётчики `0 error 6 warn 4 info` окрашены как ссылки                                                         | Они не кликаются, фильтра нет                                                                                                        |
| Ищет неиспользуемое                        | Coverage: `Never used 1`                                                                                     | Число не ведёт к компоненту. В Findings такой находки нет: при 3 сессиях не набран порог `minSessions` = 5, но UI этого не объясняет |
| Открывает находку о компоненте вне конфига | `Sessions: claude-code S1`                                                                                   | Сессия открывается с начала, а не на событии; искать приходится среди 41 строки                                                      |
| Рекомендация                               | «…or it comes from a layer that was not read (try --user)»                                                   | Это флаг CLI, в UI его применить нельзя                                                                                              |
| Открывает файл                             | `CLAUDE.md:1`                                                                                                | В VS Code работает. В браузере это серый текст                                                                                       |

### 2. «Почему мой контекст такой большой?» (Context)

- Видна сумма ≈195 и разбивка по видам. Чего в ней нет (системный промпт вендора, схемы встроенных
  тулов, схемы MCP), не сказано. Есть только карточка `Unknown size (1)` про MCP.
- Связи с реальностью нет: сколько токенов в первом вызове модели и на пике в сессиях. Эти данные
  есть на экране Sessions, но в Context их не видно.
- What-if (снять галочку и увидеть новую сумму) — сильная функция, но найти её трудно: у колонки
  чекбоксов нет видимого заголовка, подсказка только в `title`.
- Плашка `estimate` повторена над одним числом три раза: в заголовке списка агентов, в
  `CounterNote` и в `Summary`. Первая строка отчёта — длинная оговорка про o200k_base, а не ответ.

### 3. «Что на самом деле сделала эта сессия?» (Sessions)

- В списке колонки `Started / Vendor / Session / Model / Version / Events`. Чем сессия кончилась,
  сколько длилась, были ли ошибки и сабагенты, какой был пик контекста, не видно. `Model` занимает
  ~60% ширины.
- В деталях первые два ряда — метаданные (Version, Directory, Log files), затем 15 чипов с сырыми
  именами типов (`instruction.loaded`, `agent.returned`…), на 760 px они занимают 3 строки.
- Важное разбросано: `error` ×2, `mcp__tracker__create_issue → denied`, `Hook PostToolUse:Edit ·
  decision block · exit 2`, `Context compacted (auto) · 160,000 → 9,000`. Сводки «что пошло не
  так» нет.
- На одно действие приходится 2–3 строки: `tool.call Skill called` → `skill.invoked` →
  `tool.result Skill → ok`. Ходы разделены только серой меткой `T1/T2`.
- `Not in the config: instruction src/api/CLAUDE.md, skill deploy-prod` — жёлтый текст без ссылок и
  без объяснения.
- Строка лога `S1.jsonl:10` — текст, не ссылка.

### 4. «Как этот компонент связан и используется ли он?» (Graph)

- В фикстуре `14 components · 0 links`: «граф» — сетка карточек без рёбер, подсказки нет. `Rules`
  добавляет только рёбра `contains`.
- `PreToolUse:^Bash$:0.0` с `0 uses` выглядит так же, как используемые узлы. Неиспользуемое не
  выделено, отфильтровать его нельзя.
- В деталях `code-reviewer` нет того, что про него известно: находка `drift/diverged` с
  `reviewer`, место в контексте `main agent` (≈18 токенов) и сессии, где он запускался.
- Блоки `Outgoing (0) none` и `Incoming (0) none` занимают место впустую.
- Имена хуков — внутренние id: `PreToolUse:^Bash$:0.0`, `PostToolUse:Edit|W…` (обрезано).

### 5. Первый запуск без сессий

- Импорт предлагают четыре места с разными текстами: кнопка в шапке, пустая Coverage, полоса
  `UsageNotice` на Graph, пустой список Sessions. Нормально, но:
- кнопка `Import logs` в шапке не показывает ни прогресса (уведомление `trace/progress` UI не
  слушает), ни результата, ни ошибки: у неё свой `useImport()`, результат пропадает;
- пустая Coverage стоит в правой колонке; на узкой панели она ниже Context и Findings, т.е. вне
  первого экрана;
- нет короткого «с чего начать»: импортировать логи, задать бюджет, посмотреть дрейф. Сниппет
  бюджета спрятан внутри Context.

## Находки по экранам

Формат: **ID. Суть.** Свидетельство (экран, элемент, файл). Эвристика.

### Overview

- **O1. Неверная иерархия.** Первая карточка `Context at session start` при отсутствии порогов не
  требует действий; `Findings` вторая; на 760 px Coverage начинается на ~1240 px
  (`overview-760.png`). Файл `screens/Overview.tsx`. Эвристика: соответствие системы реальному
  миру — первым показывать то, что требует действия.
- **O2. Находки не сгруппированы.** 4× `trace/unknown-component`, 3× `drift/missing`, рекомендация
  повторена дословно. `overview/Findings.tsx` `FindingList`. Эвристика: эстетичный минималистичный
  дизайн.
- **O3. Счётчики уровней похожи на фильтры, но не работают.** `overview/Findings.tsx`, `actions`
  у `Card`. Эвристики: согласованность, свобода пользователя.
- **O4. Вендор не назван в сообщениях трейса.** Две строки `skill deploy-prod…` различаются только
  ссылкой `codex 019a0000` / `claude-code S1`. Текст сообщения от сервера.
- **O5. Рекомендация с флагом CLI** `(try --user)`. Сервер, `engine` (trace findings). Эвристика:
  соответствие контексту.
- **O6. `Never used N` — тупик.** Нет списка и ссылки, хотя строки с `uses === 0 && observable`
  есть в `coverage/get`, который Graph уже грузит. Не объяснено, почему нет находки (порог
  `minSessions`). `overview/Coverage.tsx`.
- **O7. Непонятные подписи легенд.** `Not judged, by the config`, `Not observable`, `Meant for one`,
  `No such kind`, `In one only`. Строки легенды не кликаются. Фраза `4 components used in sessions
  but missing from the config` не ведёт к соответствующим 4 находкам. `overview/Coverage.tsx`,
  `overview/Drift.tsx`.
- **O8. Таблица Components — только справка.** Строки не открывают Graph с фильтром по виду и
  вендору. `overview/Components.tsx`.
- **O9. Шум бейджей происхождения.** У 10 находок одинаковые `from logs`/`from config`;
  у источника, где он одинаков для группы, бейдж стоит повторять один раз. `overview/Findings.tsx`
  `originOf`.
- **O10. Карточка контекста повторяет одно и то же.** `no threshold` и `+1 of unknown size` ×4;
  с порогом это лучшая карточка, без порога — шум. `overview/Contexts.tsx` `ContextRow`.

### Graph

- **G1. Граф без рёбер не объяснён.** `0 links` в тулбаре; адаптеры порождают только
  `references` (markdown-ссылки) и `contains`. Неявные связи (главный агент → сабагенты, скиллы →
  главный агент, хук → тул) не строятся. `Graph.tsx`; рёбра — сервер, адаптеры.
- **G2. Неиспользуемое не выделено.** `0 uses` — серый текст того же веса, что `1 use`; полоса
  частоты внизу карточки нигде не объяснена. `graph/FlowView.tsx` `ComponentView`.
- **G3. Внутренние id вместо имён хуков.** `PreToolUse:^Bash$:0.0`, `PostToolUse:Edit|W…`; суффикс
  `:0.0` пользователю ничего не говорит. Те же id в таймлайне (`hook PreToolUse:Bash:0.0`).
  `graph/FlowView.tsx`, `graph/Details.tsx`, `sessions/model.ts` `nodeLabel`.
- **G4. Подписи `n/a` и легенда криптичны.** `n/a` на инструкциях значит «логи это не видят»;
  `uses: from logs ≈ tok: estimate` читается как формула. `graph/FlowView.tsx` (Panel legend).
- **G5. Панель деталей без контекста.** Нет находок по узлу, места в контекстах, сессий.
  `Outgoing (0) none` / `Incoming (0) none` во всю высоту. Главное действие (открыть файл) — мелкая
  ссылка. `graph/Details.tsx`.
- **G6. Нет фильтра по использованию** (never used / used / not in logs). `Graph.tsx`
  `FilterSelect`, `graph/model.ts` `matches`.
- **G7. Раскладка.** После открытия панели вид не подгоняется заново: группа `claude-code` упирается
  в левый край (`graph-node.png`). На 760 px легенда перекрывает заголовок группы, панель деталей
  занимает 45% высоты (`graph-760.png`). `graph/FlowView.tsx`, `Graph.tsx`.
- **G8. Флажки `Rules` и `Usage` двусмысленны** (`Rules` — фильтр или показ?). `Graph.tsx`.

### Context

- **C1. Не сказано, что не входит в сумму.** Ни слова о системном промпте вендора и встроенных
  тулах; нет сравнения с наблюдаемым первым вызовом. `context/Report.tsx` `Summary`.
- **C2. Оговорка о подсчёте занимает первую строку; `estimate` трижды над одним числом.**
  `context/Report.tsx` `CounterNote`, `context/AgentList.tsx`.
- **C3. What-if не обнаруживается.** У колонки чекбоксов только `sr-only` заголовок «Counted»,
  подсказка в `title`. `context/LinesTable.tsx`.
- **C4. `Unknown size` повторяет строку `tracker` из таблицы.** `context/Report.tsx`
  `UnknownSizes`.
- **C5. Колонка `Origin` с `from config` в каждой строке.** `context/LinesTable.tsx`.
- **C6. Разные подписи видов.** `instruction` (Context), `Instructions` (Overview), `Instruction`
  (Graph), `mcpServer` (таймлайн). `context/shared.tsx` `kindLabel`, `overview/Components.tsx`,
  `graph/model.ts`, `sessions/model.ts`.
- **C7. 760 px: список агентов обрезан** в блоке `max-h-48` с сеткой, полоски второго ряда видны
  наполовину (`context-760.png`). `context/AgentList.tsx`.
- **C8. Сниппет порога не связан с данными.** `warn: 12000, fail: 20000` при текущих ≈195; кнопки
  копирования нет. `context/Report.tsx` `thresholdSnippet`.
- **C9. Нет связи строки контекста с использованием.** Скилл в контексте всегда, а вызывался ли он
  — неизвестно, хотя данные есть в `coverage/get`. `context/LinesTable.tsx`.

### Sessions

- **S1. Список не говорит, чем сессия была.** Нет длительности (вычисляется из
  `startedAt`/`endedAt`), ошибок, сабагентов, пика контекста, компонентов вне конфига.
  `sessions/SessionList.tsx` `COLUMNS`.
- **S2. Нет поиска, сортировки и фильтра по дате.** `sessions/SessionList.tsx`.
- **S3. Шапка сессии начинается с метаданных, а не с итога.** `sessions/SessionDetail.tsx`
  `Header`.
- **S4. 15 чипов сырых типов событий.** На 760 px три строки. `sessions/SessionDetail.tsx`.
- **S5. Шум таймлайна.** Пары `tool.call`/`tool.result` связаны `callId`, но идут отдельными
  строками; 9 строк `model.call`; ходы не разделены. `sessions/Timeline.tsx`.
- **S6. `Not in the config:` без ссылок и объяснения.** `sessions/SessionDetail.tsx`.
- **S7. Строка лога не кликается**, хотя спецификация требует вести каждое событие к файлу и строке.
  Ссылки на узлы показывают сырой вид (`mcpServer tracker`). `sessions/Timeline.tsx` `Row`.
- **S8. Подпись компакции вне шкалы.** `compaction 160,000 → 9,000` на оси 0–3.5k; точки до и
  после на графике нет. `sessions/ContextChart.tsx`.
- **S9. `Input` в таблице агентов вводит в заблуждение.** 40 против `Cached 5,700`: это некешированный
  ввод. `sessions/SessionDetail.tsx` `AgentTree`.
- **S10. «← Sessions» всегда ведёт в список**, даже если пользователь пришёл из находки на
  Overview. `sessions/SessionDetail.tsx`.

### Общее

- **X1. Нет истории переходов.** `showNode`, `showSession` и `showContext` меняют вкладку без
  возврата. `store.ts`. Эвристики: свобода и контроль пользователя.
- **X2. Нет обратной связи у `Import logs` и `Reload` в шапке.** `trace/progress` не слушается;
  результат и ошибка не показываются; у каждого места свой `useImport()`. `App.tsx` `Header`,
  `api.ts`. Эвристика: видимость состояния системы.
- **X3. В браузере источники мертвы.** `components.tsx` `SourceLink`: без `transport.open` это
  `<span>`. Нет даже копирования пути.
- **X4. Вкладки без статуса.** Нельзя понять, что на Overview 6 warn, а в Sessions 3 сессии, не
  открывая вкладку. `App.tsx`.
- **X5. Клавиатура.** Нет сочетаний для вкладок и поиска. Кольцо фокуса 1px (`theme.css`
  `:focus-visible`) плохо видно на тёмных темах webview.
- **X6. Нет состояния в URL для браузера.** `demo.tsx` читает `?tab&node&session`, `main.tsx` —
  нет; обновление страницы в `daedalyze ui` теряет место.
- **X7. Числительные и подписи.** `≥1 uses`, `1 session(s)`, `1 use`/`2 uses` рядом с `n/a`.
- **X8. Ошибки без подсказки.** `ErrorView` показывает только `message`. Для `-32001`
  (конфигурация) не предлагается открыть `.daedalyze/config.yaml`. `components.tsx`.

### Сводка по эвристикам Нильсена

| Эвристика                     | Оценка | Основные находки                                 |
| ----------------------------- | ------ | ------------------------------------------------ |
| Видимость состояния           | слабо  | X2, X4, S3                                       |
| Соответствие реальному миру   | средне | O5, O7, G3, G4, S4, S9, C1                       |
| Свобода и контроль            | слабо  | X1, S10, X6                                      |
| Согласованность               | средне | C6, X7, O3, O9                                   |
| Предотвращение ошибок         | хорошо | подтверждений и опасных действий пока нет        |
| Узнавание вместо припоминания | средне | O6, G5, S6                                       |
| Гибкость и эффективность      | средне | X5, G6, S2, O3                                   |
| Минималистичный дизайн        | средне | O2, O9, O10, S5, C2, C5                          |
| Помощь при ошибках            | средне | X8, O6 (почему нет находки)                      |
| Справка                       | средне | G4, C3; объяснения есть в `title`, но не на виду |

## Предлагаемые изменения

Пометка **[server]** — нужна правка сервера, протокола или адаптера; сейчас не делается, кроме
тривиальных. Остальное — только `packages/ui`. Тексты UI — на английском, как в интерфейсе.

Состояние [server] на 2026-12-22 (после редизайна): итоги сессии (`errors`, `subagents`,
`peakContext`, отказы) и наблюдаемый контекст первого вызова есть; `sessions/list` фильтрует,
сортирует и режет по датам на сервере; текст `trace/unknown-component` исправлен (число, понятный
совет вместо `(try --user)`). Открыты: `workspace/open`, `text` в `sessions/events`, `eventIndex` в находках,
неявные рёбра в адаптерах (см. `PROGRESS.md`, «Технический долг»).

### Общее (shared)

**P1**

1. **История переходов и «Назад» (X1, S10).** В `store.ts` добавить стек `history: Place[]`
   (`{tab, nodeId?, session?, context?}`); `showNode`/`showSession`/`showContext` кладут текущее
   место в стек, `back()` его снимает. В `App.tsx` слева от вкладок кнопка `← Back`, видна при
   непустом стеке. `title`: `Back to Overview` (имя прошлой вкладки). Сочетание `Alt+←`. В
   `SessionDetail` кнопка `← Sessions` при непустом стеке и прошлой вкладке не Sessions становится
   `← Back to Overview`.
2. **Обратная связь импорта и перезагрузки (X2).** Один общий импорт: перенести `useImport` в
   `useMutation` с `mutationKey: ["trace/import"]` и читать состояние через `useMutationState` во
   всех местах, чтобы кнопки и результат были общими. Подписаться на `trace/progress` в
   `useWorkspaceChanges` и держать `{vendor, done, total}` в zustand. В шапке справа строка статуса
   `role="status"`:
   - во время: `Importing claude-code logs… 12 / 40`;
   - после: `Imported 3 sessions · 0 unchanged` (исчезает через 6 с), при сбоях
     `2 sessions failed — details` (раскрывает список как `ImportFailures`);
   - ошибка: `Import failed: <message>` с `Retry`;
   - `Reload`: `Reloading…` → `Reloaded · 23 components`.
3. **Источники в браузере (X3).** `components.tsx` `SourceLink`: без `transport.open` рендерить
   кнопку, копирующую `file:line` в буфер (`navigator.clipboard.writeText`), с текстом пути и
   иконкой-подписью `Copy`; после клика `Copied` на 1.5 с (`aria-live`). `title`:
   `Copy path — this browser cannot open files`. **[server]** метод `workspace/open {file, line}`,
   который открывает файл в `$EDITOR`/`code -g`; тогда браузер получит `open`.

**P2**

4. **Статус во вкладках (X4).** `App.tsx`: `Overview` + маленький счётчик ошибок/предупреждений
   (`6`, цвет warn, `aria-label="6 warnings"`); `Sessions` + число сессий. Данные из уже
   загруженных `workspace/overview` и `sessions/list`; без данных — без счётчика.
5. **Единые подписи видов и числительные (C6, X7).** Один модуль `src/labels.ts`: `kindLabel(kind,
   {plural?})` (`MCP server`, `Instructions`…), `plural(n, "use")`. Заменить
   `context/shared.tsx kindLabel`, `overview/Components.tsx KIND_LABEL`, `graph/model.ts
   KIND_LABEL`, `sessions/model.ts nodeLabel`. `≥1 uses` → `≥1 use`.
6. **Читаемые имена хуков (G3).** В `labels.ts` `nodeDisplayName(node)`: для `kind === "hook"`
   `${rawEvent ?? event} · ${matcher || "any tool"}` (`PreToolUse · ^Bash$`), индекс `#2` только если
   у двух хуков одинаковые событие и матчер. Сырой id остаётся в `title` и в деталях (`Id`).
   Применить в FlowView, Details, TableView, таймлайне, находках (`nodeLabel`).
7. **Правило для бейджей происхождения (O9, C5).** Бейдж ставится в заголовке карточки или
   колонки; в строке — только если он отличается от заголовка. Findings: бейдж у группы (см.
   Overview P1, п. 2), а не у каждой строки. LinesTable: колонку `Origin` убрать, бейдж в заголовок `Tokens`, в строке
   `from logs`, только если строка `observed`.
8. **URL в браузере (X6).** В `main.tsx` при `transport.host === "browser"` синхронизировать
   `tab`, `node`, `session`/`vendor`, `agent` с `location.hash` (`#tab=graph&node=…`), читать при
   старте и на `hashchange`. Тот же разбор, что в `demo.tsx`, вынести в `src/location.ts`.

**P3**

9. **Клавиатура (X5).** `Alt+1…4` — вкладки (в VS Code цифры без модификатора заняты), `/` — поиск
   на Graph, `Alt+←` — назад. Подсказка в `title` вкладок: `Overview (Alt+1)`. `theme.css`:
   `:focus-visible { outline: 2px solid var(--dz-focus); outline-offset: 2px }`.
10. **Ошибки с подсказкой (X8).** `ErrorView`: по `RpcError.code` второй строкой `-32001` →
    `The config could not be read.` + `SourceLink` на `.daedalyze/config.yaml`; `-32002` →
    `It may have been removed. Reload to refresh.` + `Reload`.

### Overview

**P1**

1. **Новая иерархия (O1, O10).** `Overview.tsx`: сверху во всю ширину полоса из четырёх плиток
   (`src/screens/overview/Health.tsx`, кнопки):
   - `Findings` — `0 errors · 6 warnings · 4 info` → прокрутка к Findings;
   - `Largest context` — `≈209 tokens · codex reviewer` + состояние порога (`no threshold` /
     `within budget` / `over warn`) → Context на этом агенте;
   - `Coverage` — `90% used · 1 never used` → список never used (п. 3);
   - `Drift` — `80% identical · 2 diverged` → находки `drift/*` (фильтр п. 2).

   Ниже полосы: левая колонка — `Findings`, затем `Context at session start`; правая — Coverage,
   Drift, Components. При одной колонке (`@4xl` нет) порядок: Health, Findings, Coverage, Context,
   Drift, Components. В `ContextRow` строку `no threshold` показывать один раз в шапке карточки:
   `No thresholds set — Set a budget` (кнопка → Context, где сниппет).
2. **Группы и фильтры находок (O2, O3, O9).** `overview/Findings.tsx`:
   - группировка по `code` при двух и более находках: заголовок группы — человеческое имя кода
     (карта в UI: `trace/unknown-component` → `Used in sessions, missing from the config`,
     `drift/diverged` → `Differs between vendors`, `drift/missing` → `Only in one vendor`,
     `context/never-loaded` → `Never loaded`, `budget/*` → `Over budget`, иначе сам код), счётчик,
     уровень, бейдж происхождения, рекомендация один раз; внутри строки только с сообщением и
     ссылками. Группа свёрнута, если в ней больше 3 строк (`Show 4 more`);
   - счётчики `0 error 6 warn 4 info` сделать переключателями `aria-pressed` (по умолчанию все
     включены); фильтр включает `findings/list` (полный список), как `Show all`;
   - фильтр по источнику: `All sources / Config / Logs / Budgets / Drift` (`f.source`).
3. **Never used — список со ссылками (O6).** `overview/Coverage.tsx`: под легендой раскрываемый
   список `Never used (1)` из `coverage/get` (`rows.filter(r => r.observable && r.uses === 0)`):
   `• codex hook PreToolUse · ^Bash$ — 0 uses in 3 sessions`, имя → `showNode`, путь →
   `SourceLink`. Если `coverage.sessions < 5`: подпись `Judged on 3 sessions; a "never used" finding
   needs 5.` Число `Never used 1` — кнопка, раскрывающая список.

**P2**

4. **Вендор в находках трейса (O4).** Пока сервер не добавит вендора в `message`: в `FindingItem`
   перед сообщением чип вендора, если `f.vendor ?? f.sessions?.[0]?.vendor` известен, а в
   сообщении его нет. **[server]** `trace/unknown-component`: `skill deploy-prod (codex) was used
   in 1 session but is not in the config`; правильное число вместо `session(s)`.
5. **Подписи Coverage и Drift (O7).** `Not judged, by the config` → `Not counted`; `Disabled` →
   `Disabled in config`; `Not observable` → `Not visible in logs` (`title`: `Always-loaded
   instructions leave no event in the logs`); `In one only` → `Only in one vendor`; `Meant for one`
   → `Marked single-vendor`; `No such kind` → `No equivalent kind`. Строки легенды Drift с
   ненулевыми значениями — кнопки, фильтрующие Findings по `drift/diverged` / `drift/missing`.
   `4 components used in sessions but missing from the config` — кнопка, фильтрующая Findings по
   `trace/unknown-component`.
6. **Рекомендация без CLI (O5).** **[server]** вместо `(try --user)`: `…or it comes from your user
   layer (~/.claude), which is not read. Add "layers: [user]" to .daedalyze/config.yaml.`
   (точный ключ — по реальной конфигурации).
7. **Переход к событию (O5-шаг).** Ссылка сессии в находке трейса открывает сессию с фильтром
   таймлайна по имени компонента (см. Sessions P1, п. 3: поиск по таймлайну). **[server]** для
   точного прыжка — `sessions[].eventIndex` в находке.

**P3**

8. **Components ведёт в Graph (O8).** Строка вида → `Graph` с фильтром `kind`; ячейка вендора →
   `kind` + `vendor` (через `useGraphView.setFilter` и `setTab("graph")`).

### Graph

**P1**

1. **Детали узла с контекстом (G5).** `graph/Details.tsx`, сверху вниз:
   - под заголовком кнопка `Open file` (`kind="primary"`; в браузере — `Copy path`), путь ниже
     мелким текстом;
   - секция `Findings (2)`: находки из `findings/list` с `nodeId === id` или `related` содержит
     `id`, с уровнем и сообщением; клик → Overview с этой находкой (или раскрытие рекомендации на
     месте);
   - секция `In context`: из `context/list`/`context/get` строки, где есть `nodeId`: `claude-code ·
     main agent · ≈18 tokens · name + description` → `showContext`. Достаточно загрузить
     `context/get` для агентов вендора узла (их немного);
   - `Outgoing`/`Incoming` при нуле обоих свернуть в одну строку `No links in the config`.
2. **Фильтр и выделение неиспользуемого (G2, G6).** В тулбар `Graph.tsx` `FilterSelect` `Usage`:
   `Any usage / Used / Never used / Not in logs` (по `GraphNode.usage`). В `ComponentView` при
   `usage.state === "counted" && uses === 0` пунктирная рамка, бейдж `unused` цвета warn вместо
   `0 uses`. Coverage `Never used` (Overview P1, п. 3) может открывать Graph с `Usage = Never used`.

**P2**

3. **Граф без рёбер (G1).** Если `visible.edges.length === 0`, в правом нижнем углу полотна
   (там, где `Laying out…`) плашка: `No links between these components: the files do not reference
   each other.` + кнопки `Show rules` и `Open table`. **[server]** неявные рёбра в адаптерах:
   главный агент `canDelegate` → агенты проекта, `canInvoke` → скиллы и команды, хук `matches` →
   тулы MCP-сервера; без них граф остаётся плиткой.
4. **Легенда (G4).** `graph/FlowView.tsx` Panel: `Badge: uses in sessions (from logs)`, `≈ tok:
   tokens, estimate`, `Bottom bar: share of the most used`, `not logged: the logs cannot show
   this kind`. На ширине < 900 px легенда сворачивается в кнопку `Legend`. На узле `n/a` → `not
   logged`.
5. **Раскладка (G7).** При открытии и закрытии панели деталей (`nodeId` из `undefined` в значение
   и обратно) вызывать `fitView` с тем же `FIT`, если пользователь не двигал вид (`moved`). На
   `< md` панель деталей — нижний лист высотой `max-h-[55%]` с ручкой и кнопкой `Expand`.
6. **Подписи тулбара (G8).** `Rules` → `Show rules`, `Usage` → `Show usage`.

**P3**

7. Счётчик в тулбаре `14 components · 0 links` дополнить `· 1 unused` (кнопка, ставит фильтр).

### Context

**P1**

1. **Что входит и не входит (C1).** `context/Report.tsx` `Summary`: под суммой строка
   `Counts only what your config adds. Not included: the vendor's system prompt and built-in tool
   schemas, MCP tool schemas (1 server).` **[server]** блок `Observed in sessions`:
   `First model call: median ≈N · peak N (from logs)` — агрегат по `ContextSample` для
   вендора/агента в `context/get` или отдельный метод; тогда пользователь видит разницу между «моя
   конфигурация» и «реальный контекст».
2. **What-if на виду (C3).** `context/LinesTable.tsx`: видимый заголовок колонки `Count`, над
   таблицей строка `Uncheck a row to see the total without it.`; когда что-то снято, в шапке
   отчёта постоянная плашка `What-if: −152 tokens without 1 component · Reset`.

**P2**

3. **Меньше повторов `estimate` (C2).** Убрать бейдж в `AgentList` (оставить в шапке отчёта);
   `CounterNote` перенести под таблицу мелким текстом или в `title` бейджа `estimate` у суммы.
4. **`Unknown size` внутрь таблицы (C4).** Строка с `?` уже есть; объяснение — сноской под
   таблицей: `? — size unknown: MCP tool schemas come from the running server, which Harness
   DevTools never starts.` Карточку `UnknownSizes` убрать.
5. **Сниппет порога от данных (C8).** `thresholdSnippet` предлагает `warn` = текущая сумма × 1.25,
   округлённая вверх до 500, `fail` = × 1.5; кнопка `Copy` у блока `pre`.
6. **Колонка `Used` (C9).** В `LinesTable` колонка `Used in sessions` из `coverage/get` (`3 uses ·
   2 sessions`, `not logged`, `—` без сессий), бейдж `from logs` в заголовке.
7. **760 px (C7).** На `< md` список агентов — один `select` `Agent` с группами `optgroup` по
   вендору и суммой в подписи (`code-reviewer — ≈208`), вместо обрезанной сетки.

### Sessions

**P1**

1. **Сводка проблем в шапке сессии (S3, S6).** `sessions/SessionDetail.tsx` `Header`: первая
   строка — заголовок, длительность и итог: `claude-code S1 · 33s · 2 turns · 1 subagent`. Вторая —
   чипы проблем, только ненулевые:
   - `2 errors` → фильтр `types=[error]`;
   - `1 compaction` → `context.compacted`;
   - `2 not in config` → раскрывает пояснение и ссылки (п. 2).

   Метаданные (Model, Version, Directory, Log files) — в свёрнутый блок `Details`. **[server]**
   `counts` по исходам: `deniedCalls`, `failedTools`, `hookBlocks`, чтобы добавить чипы
   `1 denied`, `1 blocked by hook` с фильтром.
2. **`Not in the config` объяснить (S6).** Каждое имя — кнопка, фильтрующая таймлайн по нему
   (п. 3); после списка `title`/подпись: `Used in this session but absent from the current config:
   renamed, removed, or from a layer that is not read.` + ссылка `See finding` → Overview с
   фильтром `trace/unknown-component`.
3. **Поиск по таймлайну.** Поле `Filter events` в шапке `Timeline`: фильтрует по `describe(e).text`,
   `detail`, `refs`. На клиенте — по загруженным страницам с пометкой `Searching loaded events
   (500 of 12,345)`. **[server]** параметр `text` в `sessions/events` для длинных сессий.

**P2**

4. **Семейства событий вместо 15 чипов (S4).** Чипы: `Prompts`, `Model`, `Tools` (`tool.*`,
   `mcp.call`), `Skills & agents`, `Hooks`, `Context` (`instruction.loaded`, `context.compacted`),
   `Errors`; сырые типы — в `title` и в выпадающем `More types`. Цвета те же (`TYPE_COLOR`).
5. **Компактный таймлайн (S5).** `sessions/Timeline.tsx`: режим `Compact` (по умолчанию) и `All
   events`. В Compact:
   - `tool.call` + `tool.result` с одним `callId` — одна строка `Read users.ts → ok · 26 B · 1s`
     (если результат на другой странице, строка показывает `…`, пока она не загрузится);
   - перед первым событием нового `turn` строка-разделитель `Turn 2 · prompt 124 B`;
   - `model.call` — приглушённая строка или значок в колонке времени;
   - номер события и строка лога остаются в `title`.
6. **Список сессий информативнее (S1).** Колонка `Duration` из `startedAt`/`endedAt` (клиент).
   `Version` — в `title` строки. `Model` сократить до `minmax(0,14rem)`. **[server]** в
   `SessionSummary`: `errors`, `subagents`, `peakContext`, `unbound`; колонки `Errors` (цвет
   error, если > 0), `Peak ctx`, `Agents`.
7. **Подпись компакции (S8).** `sessions/ContextChart.tsx`: если `compactedFrom` выше оси, писать
   `compaction: 160k → 9k (off scale)` и рисовать стрелку вниз у верхнего края; или включать
   `compactedFrom` в шкалу переключателем `Include pre-compaction size`.
8. **Подписи таблицы агентов (S9).** `Input` → `Uncached in`, `Cached` → `Cache read`, `title` у
   каждой колонки; колонка `Total in` = input + cached + cache write.

**P3**

9. **Сортировка и фильтр по дате в списке (S2).** **[server]** `sessions/list` `sort`, `from`,
   `to`.
10. **Строка лога как ссылка (S7).** **[server]**/оболочка: `open` для абсолютных путей вне
    репозитория (сейчас `FileLocation.file` — путь в репозитории) — тогда `S1.jsonl:10` станет
    `SourceLink`. Ссылки на узлы в строке — через `nodeDisplayName` (`MCP server tracker`).

### Первый запуск (без сессий)

**P2**

1. На Overview при `coverage.sessions === 0` плитка `Coverage` в полосе Health становится
   призывом: `No sessions yet — Import logs` (общий импорт, см. shared P1, п. 2). Тот же
   `Empty` в Coverage остаётся.
2. Карточка `Get started` вверху Overview, пока не выполнены шаги (флаги — из данных, не из
   хранилища): `1. Import session logs` (sessions > 0), `2. Set a context budget` (есть хоть один
   `threshold`; ведёт на Context со сниппетом), `3. Review drift` (если вендоров ≥ 2). Кнопка
   `Dismiss` прячет карточку на сессию UI.

## Изменения, требующие сервера или протокола

| #   | Что                                                                                        | Где                        | Ради чего          |
| --- | ------------------------------------------------------------------------------------------ | -------------------------- | ------------------ |
| 1   | Вендор в `message` находок `trace/unknown-component`, правильное число вместо `session(s)` | engine, trace findings     | O4, X7             |
| 2   | Рекомендация без `--user`                                                                  | engine                     | O5                 |
| 3   | `eventIndex` у примеров сессий в находках трейса                                           | engine, `Finding.sessions` | прыжок к событию   |
| 4   | `minSessions` в ответе `coverage/get`/`workspace/overview` (тривиально)                    | server                     | подпись в Coverage |
| 5   | Неявные рёбра (`canDelegate`, `canInvoke`, `matches`)                                      | адаптеры                   | G1                 |
| 6   | Наблюдаемый контекст по агенту (первый вызов, пик)                                         | server, `context/get`      | C1                 |
| 7   | Исходы в `SessionDetail.counts` (denied, failed, hook block)                               | server                     | Sessions P1        |
| 8   | `errors`, `subagents`, `peakContext`, `unbound` в `SessionSummary`                         | store, server              | S1                 |
| 9   | `text` в `sessions/events`; `sort`, `from`, `to` в `sessions/list`                         | server                     | поиск, S2          |
| 10  | `workspace/open` для браузера; `open` абсолютных путей логов в оболочке                    | server, shells/vscode      | X3, S7             |

## Замечания для UI-дизайна (чёрная тема с красным неоном)

- **Красный занят ошибками.** Если акцент бренда — неоновый красный (активная вкладка, фокус,
  primary-кнопки), уровень `error` должен отличаться не только цветом: значок и слово `ERROR`
  уже есть (`Level`), добавить заливку или иконку у строки; warn — янтарный, info — нейтральный
  или голубой. Нельзя, чтобы кнопка `Import logs` и строка ошибки выглядели одинаково.
- **Спецификация требует, чтобы тема шла за IDE.** Чёрно-красную палитру разумно сделать
  значениями по умолчанию для браузера (`daedalyze ui`) и тёмной темы без `--vscode-*`, а в VS Code
  менять только акцентные токены (`--dz-focus`, `--dz-button`, активная вкладка), сохраняя фон и
  текст IDE.
- Неон хорош для 1–2 элементов на экране: активная вкладка, кольцо фокуса, выбранный узел графа,
  полоса Health. Свечение на каждой карточке разрушит иерархию из Overview P1.
- Цвета видов (`KIND_COLOR`) и событий (`TYPE_COLOR`) несут смысл: при смене палитры красный
  `chart-5` (MCP server) не должен совпадать с акцентом и с `error`.
- Кольцо фокуса — 2 px, контраст к фону ≥ 3:1 (WCAG 2.2 Focus Appearance).
