# Workstud LMS

Система управления обучением колледжа (ГБПОУ «ЧГТК им. М.И. Щадова»): приём и проверка студенческих работ, лекции и тесты, чаты и объявления — в одном веб-приложении.

## Возможности

**Студент**
- предметы и темы своей группы: лекции, тесты, задания с материалами;
- сдача работ файлами или ссылкой, статусы проверки, чат по каждой сдаче;
- групповой чат с преподавателем, объявления, «Вся учёба» (история после завершения);
- поддержка, поиск, тёмная/светлая тема.

**Преподаватель**
- предметы, темы (лекции / тесты / задания), конструктор тестов, импорт тем из CSV;
- привязка предметов к группам, приём заявок студентов в группу;
- проверка работ: принять / отклонить, чат по сдаче, уведомления о новых работах;
- объявления и чат группы, корзина с восстановлением.

**Администратор**
- преподаватели, студенты, группы; одобрение заявок на регистрацию;
- модерация контента и работ, поддержка пользователей;
- настройки, аудит действий, сессии, мониторинг (slow-log), корзина;
- импорт/экспорт CSV, бэкапы, обновление и перезапуск сервиса из админки.

**Общее:** демо-режим для знакомства без реальных данных, rate-limit и CSRF-защита, CSP, soft-delete с корзиной.

## Скриншоты

Скриншоты получены из e2e-тестов (Playwright, `npm run test:e2e`), демо-режим.

| Вход и демо-режим | Админка: группы и массовые операции |
|---|---|
| ![Вход](screenshots/login-demo.png) | ![Админка](screenshots/admin-groups.png) |

| Преподаватель: предмет (темы, тесты, задания) | Преподаватель: карточка группы |
|---|---|
| ![Предмет](screenshots/teacher-subject.png) | ![Группа](screenshots/teacher-group.png) |

| Студент: мои предметы | Студент: мои задания и статусы |
|---|---|
| ![Предметы](screenshots/student-subjects.png) | ![Задания](screenshots/student-assignments.png) |

| Студент: чат с преподавателем | |
|---|---|
| ![Чат](screenshots/student-chat.png) | |

## Стек

- **Backend:** Node.js ≥ 22, Express 5, EJS, PostgreSQL (pg), connect-pg-simple (сессии в БД), express-session, multer (загрузки), sanitize-html, helmet.
- **Frontend:** ванильный JS без сборки, Quill (редактор), PDF.js (просмотр файлов); стили и скрипты только внешние (правила `Giga.md`).
- **Тесты:** `node --test` (юнит), Playwright (e2e).

## Быстрый старт (разработка)

```bash
cp .env.example.dev .env     # Windows: copy .env.example.dev .env
npm install
npm run dev                  # node --watch, http://localhost:3000
```

- Нужен запущенный PostgreSQL: создайте БД и укажите `PGHOST` / `PGPORT` / `PGDATABASE` / `PGUSER` / `PGPASSWORD` в `.env` (или `DATABASE_URL`). Схема создаётся автоматически при старте.

- Студент: `/login/student`, преподаватель: `/login/teacher`, админ: `/admin/login`.
- В dev доступен демо-режим (`DEMO_MODE=true`): вход кнопками без пароля, демо-данные создаются автоматически.
- Первый админ создаётся из `ADMIN_NAME` / `ADMIN_PASSWORD` в `.env`.

## Тесты и документация

```bash
npm run test:unit     # юнит-тесты (node --test)
npm run test:e2e      # e2e (Playwright); отчёт и скриншоты — playwright-report/
npm run docs          # JSDoc → docs/
```

## Структура проекта

```
server.js / app.js     вход и middleware-цепочка
config/                env, лимиты файлов, меню, настройки
database/              схема PostgreSQL, сиды, ротация логов
middleware/            csp, csrf, rate-limit, сессии, загрузка пользователя
routes/                public / auth / api / files / student / teacher / admin
services/              чаты, загрузчики сущностей, Yandex OAuth
utils/                 data, file, quiz, security, storage, system
views/                 EJS-шаблоны по ролям + общие партиалы
public/                css, js, шрифты, vendor (Quill, PDF.js)
data/                  рантайм: хранилище файлов и бэкапы (gitignore)
test/ test_unit/       e2e и юнит-тесты
```

Подробная карта — **[Project.md](Project.md)**: маршруты → файлы, таблицы БД, структура хранилища, индекс «где искать».

## Развёртывание

> Все команды ниже выполняются от обычного пользователя с `sudo`.
> Сервис и все операции с репозиторием (`git pull`, `npm ci`) работают
> от выделенного пользователя **`lms`**, а не root. Поэтому SSH-ключ, права
> на `/opt/lms` и доступ к журналу настраиваются именно для `lms`.

### 1. Подготовка сервера

Установите Node.js (v22+):
```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
```

Установите Git:
```bash
sudo apt install -y git
```

### 2. Создание пользователя

LMS работает от выделенного пользователя `lms`, а не root.
Сразу создаём домашний каталог (нужен для SSH-ключа и кэша npm) и добавляем
в группу `systemd-journal`, чтобы админка могла читать логи сервиса.

```bash
sudo useradd --system --create-home --home-dir /var/lib/lms --shell /usr/sbin/nologin lms
sudo usermod -aG systemd-journal lms
sudo mkdir -p /opt/lms
sudo chown lms:lms /opt/lms
```

> `nologin` не мешает командам `sudo -u lms …` ниже: sudo запускает указанную
> команду напрямую, а не через login-оболочку пользователя.

### 3. SSH-ключ и клонирование репозитория

Ключ генерируется **для пользователя `lms`** — именно он будет делать
`git pull` из админки. Ключ в `~/.ssh` вашего текущего пользователя не подойдёт.

```bash
sudo -u lms mkdir -p /var/lib/lms/.ssh
sudo -u lms chmod 700 /var/lib/lms/.ssh
sudo -u lms ssh-keygen -t ed25519 -C "lms-deploy" -f /var/lib/lms/.ssh/id_ed25519 -N ""
sudo -u lms bash -c 'ssh-keyscan gitverse.ru >> /var/lib/lms/.ssh/known_hosts'
sudo -u lms chmod 600 /var/lib/lms/.ssh/known_hosts
```

Покажите публичный ключ владельцу репозитория для добавления в gitverse.ru:
```bash
sudo cat /var/lib/lms/.ssh/id_ed25519.pub
```

> SSH ищет ключи в `$HOME/.ssh`. Поскольку домашняя директория `lms` —
> `/var/lib/lms`, а не `/home/lms`, создаём symlink, чтобы SSH нашёл ключи:
> ```bash
> sudo ln -s /var/lib/lms /home/lms
> sudo chown -h lms:lms /home/lms
> ```

Клонируем **от `lms`**, чтобы весь репозиторий сразу принадлежал ему
(иначе `git pull`/`npm ci` из админки упрутся в права и «dubious ownership»):
```bash
sudo -u lms git clone git@gitverse.ru:InternetSecurityAccess/lms.git /opt/lms
```

Если клонировали от другого пользователя — передайте права:
```bash
sudo chown -R lms:lms /opt/lms
```

### 4. Настройка окружения

Скопируйте шаблон продакшена:
```bash
cd /opt/lms
sudo -u lms cp .env.example.prod .env
sudo -u lms nano .env
```

**Обязательно изменить:**

| Параметр | Что изменить |
|----------|-------------|
| `ADMIN_PASSWORD` | Установите надёжный пароль |
| `SESSION_SECRET` | Сгенерируйте: `node -e "console.log(require('crypto').randomBytes(64).toString('hex'))"` |
| `TRUST_PROXY` | `true` — обязательно при работе за nginx/Cloudflare; без этого POST-запросы (логин, сдачи) возвращают 403 из-за CSRF, а rate-limit видит все IP как один |
| `HOST` | `127.0.0.1` при работе за nginx — чтобы порт 3000 не был доступен извне в обход HTTPS. `0.0.0.0` допустим только если порт закрыт firewall |

**Можно оставить как есть:**

| Параметр | Значение по умолчанию |
|----------|----------------------|
| `PORT` | `3000` |
| `ADMIN_NAME` | `admin` |
| `ADMIN_DISPLAY_NAME` | `Администратор` |

### 5. Установка зависимостей

Ставим от `lms`, чтобы `node_modules` принадлежал ему (админка потом делает
`npm ci` от этого же пользователя):
```bash
cd /opt/lms
sudo -u lms npm ci --omit=dev
```

> `npm ci` требует `package-lock.json` в репозитории. Если lock-файл ещё
> не закоммичен, временно используйте `npm install --omit=dev`.

### 6. Установка systemd-сервиса

```bash
sudo cp lms.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable lms
sudo systemctl start lms
sudo systemctl status lms
```

Если сервис не запускается — диагностика:
```bash
sudo journalctl -u lms -n 30 --no-pager   # логи сервиса
ls -la /opt/lms/                          # права на папку (должен быть lms)
sudo chown -R lms:lms /opt/lms            # при необходимости исправить права
sudo systemctl restart lms
```

#### Sudoers для админки (перезапуск, логи)

Админка LMS перезапускает сервис и очищает логи командами `systemctl` и `journalctl`.
От пользователя `lms` это требует sudo-правила. Добавляем `!requiretty`, чтобы `sudo`
не требовал интерактивный терминал (Node.js запускает команды через `execFile` без TTY):

```bash
cat > /etc/sudoers.d/lms << 'EOF'
Defaults:lms !requiretty
lms ALL=(root) NOPASSWD: /usr/bin/systemctl restart lms, /usr/bin/systemctl reload lms, /usr/bin/systemctl status lms --no-pager, /usr/bin/journalctl --rotate --flush
EOF
sudo chmod 440 /etc/sudoers.d/lms
sudo visudo -c
```

> **Путь к бинарям:** на современных Debian/Ubuntu это `/usr/bin/systemctl`
> и `/usr/bin/journalctl` (merged-usr). Уточните `command -v systemctl journalctl`
> и подставьте фактические пути — sudo сопоставляет пути строго, правило с
> `/bin/systemctl` может не сработать.
>
> **Аргументы — точь-в-точь:** sudoers сверяет команду с аргументами целиком.
> Код вызывает `sudo journalctl --rotate --flush` (оба флага одной командой),
> поэтому в правиле нужен один пункт `… --rotate --flush`, а не два отдельных
> `--rotate` и `--flush` — иначе совпадения нет и sudo запросит пароль.
>
> Вызовы идут через `sudo -n` (`routes/admin/system.js`): при отсутствии
> правила отказ мгновенный и понятный, без запроса пароля.

### 7. Nginx и HTTPS

> **В production HTTPS обязателен.** Cookie-флаг `Secure` включается автоматически
> при `NODE_ENV=production`; по HTTP браузер не сохраняет cookie, и возникает
> бесконечный цикл «логин → снова логин».

Установка:
```bash
sudo apt install -y nginx
sudo apt install -y certbot python3-certbot-nginx
```

Конфиг `/etc/nginx/sites-available/lms`:
```nginx
server {
    listen 80;
    server_name lms.chgtk.ru;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_cache_bypass $http_upgrade;
    }
}
```

`X-Forwarded-Proto`/`X-Forwarded-For` обязательны: с `TRUST_PROXY=true` Express
берёт из них схему (https) и реальный IP клиента для CSRF и rate-limit.

Активация:
```bash
sudo ln -s /etc/nginx/sites-available/lms /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d lms.chgtk.ru
```

### 8. Проверка

Откройте в браузере: `https://<домен>`

Проверьте логи:
```bash
sudo journalctl -u lms -f
```

### 9. Обновление на сервере

**Через админку (после входа)**
1. **Настройки → Система → Обновить** — выполняет `git reset --hard origin/master`
   (отбрасывает локальные правки отслеживаемых файлов), затем `git pull`
   и `npm ci --omit=dev` (deterministic-установка из lock-файла). `.env` и `data/` в `.gitignore` и не затрагиваются.
2. **Настройки → Система → Перезапустить** — `systemctl restart lms`
   (см. примечание про sudo в §6).

**Вручную**
```bash
cd /opt/lms
sudo -u lms git pull origin master
sudo -u lms npm ci --omit=dev
sudo systemctl restart lms
```

## Документация

- **[Project.md](Project.md)** — карта приложения: маршруты, БД, хранилище, «где искать».
- **[Giga.md](Giga.md)** — инженерные правила проекта (безопасность, EJS, SQL, стиль).
- **[Отчёт аудита Workstud LMS.md](Отчёт%20аудита%20Workstud%20LMS.md)** — текущие проблемы и план исправлений.
- `docs/` — сгенерированная JSDoc-документация (`npm run docs`).
