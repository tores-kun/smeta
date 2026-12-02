# 🤖 Telegram-бот «Смета электрика»

Говорите или пишете, какие работы нужны, или присылаете фото рукописного списка — бот собирает смету по **вашему прайсу** и отдаёт PDF / Excel.

- **ИИ** (Gemini) понимает речь, текст и почерк и вызывает функции над сметой; **деньги считает код**, а не нейросеть — цены только из прайса.
- **Голос**: Groq Whisper (русский), запасной вариант — сам Gemini.
- Прайс и комбо-позиции берутся из `../data.js` и `../combos.js` — тех же файлов, что у PWA-приложения.
- Каждый пользователь имеет свой прайс и свои сметы (файлы в `data/users/`).
- **Обучается**: скажите «на точку считай 3 самореза» или «постоянным клиентам скидка 5%» — бот запомнит навсегда (нормы расхода, правила; цены тоже). `/rules` — посмотреть, «забудь правило 1» — удалить.
- Скидки/надбавки, свои позиции, откат последнего изменения, несколько смет, экспорт в файл для PWA (`/app`).

## Запуск

Нужен Node.js ≥ 20.6.

```bash
cd bot
npm ci
cp .env.example .env     # впишите токен бота и ключи
npm start
```

Что нужно получить:

| Что | Где |
|---|---|
| `TELEGRAM_BOT_TOKEN` | Telegram → @BotFather → `/newbot` |
| `GEMINI_API_KEY` | https://aistudio.google.com/apikey (бесплатный уровень) |
| `GROQ_API_KEY` | https://console.groq.com/keys (бесплатный уровень, для голоса) |
| `ALLOWED_USER_IDS` | ваш Telegram ID: запустите бота без этого поля и напишите ему — он ответит вашим ID |

Бот закрыт для посторонних: отвечает только пользователям из `ALLOWED_USER_IDS`.

## Развёртывание на VPS (systemd)

```bash
# от root
useradd -r -s /usr/sbin/nologin smeta
git clone -b claude/telegram-estimate-bot-lvocpz https://github.com/tores-kun/smeta.git /opt/smeta
cd /opt/smeta/bot
npm ci --omit=dev
mkdir -p data                       # папка должна существовать до старта сервиса
cp .env.example .env && nano .env   # токен бота и ключи
chown -R smeta:smeta /opt/smeta && chmod 600 .env
cp deploy/smeta-bot.service /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now smeta-bot
journalctl -u smeta-bot -f          # логи
```

Обновление (от root): `cd /opt/smeta && git pull && cd bot && npm ci --omit=dev && chown -R smeta:smeta /opt/smeta && systemctl restart smeta-bot`.
Резервная копия: папка `data/` (прайсы и сметы пользователей).

## Тесты

```bash
npm test
```

## Приватность

Текст и фото уходят в Gemini/Groq. На бесплатных уровнях провайдеры могут использовать запросы для улучшения моделей — учитывайте это, если диктуете имена клиентов и адреса.
